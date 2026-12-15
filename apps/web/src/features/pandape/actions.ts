"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { isDemoMode } from "@harly/config";

import { getTranslations } from "@/i18n/server";
import { operationPermission } from "@/features/workspaces/operation-permissions";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { createLogger } from "@/lib/logger";

import { createPandapeClient, PandapeApiError, type PandapeVacancy } from "./client";
import { importedPandapeJobs, importPandapeVacancies, type PandapeJobImportOutcome } from "./service";
import {
  distinctFolderNames,
  isPandapeStageKind,
  MAX_PANDAPE_SELECTION,
  pandapeStatusKey,
  suggestPandapeStageKind,
  type PandapeStageKind,
  type PandapeVacancyStatusKey,
} from "./shared";

const log = createLogger("pandape-import");

/** Most vacancies one listing returns to the browser (newest first). */
const MAX_LISTED = 1_000;

const credentialsSchema = z.object({
  clientId: z.string().trim().min(1).max(200),
  clientSecret: z.string().trim().min(1).max(500),
});

export type PandapeVacancyView = {
  idVacancy: number;
  title: string;
  city: string | null;
  status: PandapeVacancyStatusKey;
  publishedAt: string | null;
  openings: number;
  importedJobId: string | null;
};

type Failure = { ok: false; error: string };

async function guard(): Promise<{ ok: true; workspaceId: string; userId: string } | Failure> {
  const t = await getTranslations("server.pandape");
  // The public demo makes no outbound calls with visitor-supplied keys.
  if (isDemoMode()) return { ok: false, error: t("disabledInDemo") };
  try {
    const context = await requirePermission(operationPermission("job.create"));
    return { ok: true, workspaceId: context.organization.id, userId: context.user.id };
  } catch {
    return { ok: false, error: t("noPermission") };
  }
}

async function failure(error: unknown): Promise<Failure> {
  const t = await getTranslations("server.pandape");
  if (error instanceof PandapeApiError) return { ok: false, error: t(`errors.${error.code}`) };
  log.error({ err: error }, "Pandapé request failed");
  return { ok: false, error: t("errors.unavailable") };
}

function client(credentials: z.infer<typeof credentialsSchema>) {
  return createPandapeClient({ clientId: credentials.clientId, clientSecret: credentials.clientSecret });
}

function publishedAt(vacancy: PandapeVacancy): string | null {
  if (!vacancy.publishedDate) return null;
  const time = Date.parse(vacancy.publishedDate);
  // Pandapé sends 0001-01-01 for never-published processes.
  return Number.isFinite(time) && time > Date.UTC(1900, 0, 1) ? new Date(time).toISOString() : null;
}

const listSchema = credentialsSchema.extend({
  status: z.number().int().min(1).max(7).nullable().optional(),
  internal: z.boolean().nullable().optional(),
});

/**
 * Step 1 and 2: checks the credentials and lists the Pandapé processes, with
 * the Harly job each one was already imported into. The credentials are used
 * for this request only and never stored.
 */
export async function listPandapeVacanciesAction(
  input: z.input<typeof listSchema>,
): Promise<{ ok: true; vacancies: PandapeVacancyView[]; total: number } | Failure> {
  const access = await guard();
  if (!access.ok) return access;
  const parsed = listSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: (await getTranslations("server.pandape"))("invalidRequest") };
  try {
    const vacancies = await client(parsed.data).listVacancies({
      status: parsed.data.status ?? null,
      internal: parsed.data.internal ?? null,
    });
    const listed = vacancies
      .slice()
      .sort((a, b) => (publishedAt(b) ?? "").localeCompare(publishedAt(a) ?? "") || b.idVacancy - a.idVacancy)
      .slice(0, MAX_LISTED);
    const imported = await importedPandapeJobs(access.workspaceId, listed.map((vacancy) => vacancy.idVacancy));
    return {
      ok: true,
      total: vacancies.length,
      vacancies: listed.map((vacancy) => ({
        idVacancy: vacancy.idVacancy,
        title: (vacancy.job ?? "").trim() || `Pandapé #${vacancy.idVacancy}`,
        city: vacancy.city?.trim() || null,
        status: pandapeStatusKey(vacancy.status),
        publishedAt: publishedAt(vacancy),
        openings: Math.max(1, vacancy.numberVacancies ?? 1),
        importedJobId: imported.get(vacancy.idVacancy)?.jobId ?? null,
      })),
    };
  } catch (error) {
    return failure(error);
  }
}

const selectionSchema = credentialsSchema.extend({
  vacancyIds: z.array(z.number().int().positive()).min(1).max(MAX_PANDAPE_SELECTION),
});

/** Step 3: the folders of the chosen processes, with a suggested kind for each name. */
export async function loadPandapeStagesAction(
  input: z.input<typeof selectionSchema>,
): Promise<
  | { ok: true; names: Array<{ name: string; suggested: PandapeStageKind; processes: number }> }
  | Failure
> {
  const access = await guard();
  if (!access.ok) return access;
  const parsed = selectionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: (await getTranslations("server.pandape"))("invalidRequest") };
  try {
    const pandape = client(parsed.data);
    const lists = [];
    for (const id of [...new Set(parsed.data.vacancyIds)]) lists.push(await pandape.listFolders(id));
    const usage = new Map<string, number>();
    for (const folders of lists) {
      for (const name of new Set(folders.map((folder) => folder.name))) usage.set(name, (usage.get(name) ?? 0) + 1);
    }
    return {
      ok: true,
      names: distinctFolderNames(lists).map((name) => ({
        name,
        suggested: suggestPandapeStageKind(name),
        processes: usage.get(name) ?? 0,
      })),
    };
  } catch (error) {
    return failure(error);
  }
}

const importSchema = selectionSchema.extend({
  stageKinds: z.record(z.string().max(200), z.string()).refine(
    (kinds) => Object.values(kinds).every(isPandapeStageKind),
  ),
});

/**
 * Step 4: creates the jobs. Vacancy data and folders are read from Pandapé
 * again here rather than trusted from the browser; vacancies already imported
 * into a live job are skipped.
 */
export async function importPandapeJobsAction(
  input: z.input<typeof importSchema>,
): Promise<{ ok: true; outcomes: PandapeJobImportOutcome[] } | Failure> {
  const access = await guard();
  if (!access.ok) return access;
  const parsed = importSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: (await getTranslations("server.pandape"))("invalidRequest") };
  try {
    const pandape = client(parsed.data);
    const wanted = new Set(parsed.data.vacancyIds);
    const vacancies = (await pandape.listVacancies()).filter((vacancy) => wanted.has(vacancy.idVacancy));
    const foldersByVacancy = new Map<number, Awaited<ReturnType<typeof pandape.listFolders>>>();
    for (const vacancy of vacancies) foldersByVacancy.set(vacancy.idVacancy, await pandape.listFolders(vacancy.idVacancy));
    const outcomes = await importPandapeVacancies({
      workspaceId: access.workspaceId,
      actorUserId: access.userId,
      vacancies,
      foldersByVacancy,
      stageKinds: parsed.data.stageKinds as Record<string, PandapeStageKind>,
    });
    revalidatePath("/dashboard/jobs");
    return { ok: true, outcomes };
  } catch (error) {
    return failure(error);
  }
}
