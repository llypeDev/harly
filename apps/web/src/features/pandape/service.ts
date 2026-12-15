import "server-only";

import { and, eq, inArray, isNull } from "drizzle-orm";

import { db, externalReferences, jobs } from "@harly/db";

import { sanitizeRichHtml } from "@/features/career-page/rich-html";
import { createJobForApi } from "@/features/jobs/service";
import { logAuditEvent } from "@/lib/audit-log";
import { createLogger } from "@/lib/logger";

import type { PandapeVacancy, PandapeVacancyFolder } from "./client";
import { planPipeline } from "./pipeline";
import {
  harlyStatusForPandape,
  pandapeDescriptionHtml,
  type PandapeStageKind,
} from "./shared";

const log = createLogger("pandape-import");

export const PANDAPE_SOURCE = "pandape";
const JOB_ENTITY = "job";
const MAX_TITLE = 200;
const MAX_KEYWORDS = 20;

/** Live Harly jobs already created from these Pandapé vacancies, by vacancy id. */
export async function importedPandapeJobs(
  workspaceId: string,
  vacancyIds: readonly number[],
): Promise<Map<number, { jobId: string; title: string }>> {
  if (vacancyIds.length === 0) return new Map();
  const rows = await db
    .select({ externalId: externalReferences.externalId, jobId: jobs.id, title: jobs.title })
    .from(externalReferences)
    .innerJoin(
      jobs,
      and(eq(jobs.id, externalReferences.entityId), eq(jobs.workspaceId, externalReferences.workspaceId), isNull(jobs.deletedAt)),
    )
    .where(
      and(
        eq(externalReferences.workspaceId, workspaceId),
        eq(externalReferences.source, PANDAPE_SOURCE),
        eq(externalReferences.entity, JOB_ENTITY),
        inArray(externalReferences.externalId, vacancyIds.map(String)),
      ),
    );
  return new Map(rows.map((row) => [Number(row.externalId), { jobId: row.jobId, title: row.title }]));
}

/** The values a Pandapé vacancy brings to a new Harly job. */
export function jobValuesFromVacancy(vacancy: PandapeVacancy) {
  const title = (vacancy.job ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_TITLE) || `Pandapé #${vacancy.idVacancy}`;
  const keywords = [
    ...new Set((vacancy.tags ?? []).map((tag) => tag.trim()).filter((tag) => tag.length > 0 && tag.length <= 60)),
  ].slice(0, MAX_KEYWORDS);
  const html = pandapeDescriptionHtml(vacancy.description);
  return {
    title,
    description: html ? sanitizeRichHtml(html, { allowEmbeds: false, placeholder: "" }) : "",
    location: vacancy.city?.trim() || null,
    openings: Math.min(1000, Math.max(1, vacancy.numberVacancies ?? 1)),
    keywords,
    status: harlyStatusForPandape(vacancy.status),
    employmentType: "full_time" as const,
    workplaceType: "onsite" as const,
  };
}

class AlreadyImported extends Error {
  constructor(readonly jobId: string) {
    super("alreadyImported");
  }
}

export type PandapeJobImportOutcome =
  | { idVacancy: number; outcome: "created"; jobId: string; title: string }
  | { idVacancy: number; outcome: "skipped"; jobId: string; title: string }
  | { idVacancy: number; outcome: "failed"; title: string };

/**
 * Creates one Harly job per Pandapé vacancy, with the process's folders as its
 * pipeline (kinds as the importer confirmed them). A vacancy already imported
 * into a live job is skipped, so running the migration again never duplicates:
 * the reference row is written in the job's own transaction and is unique per
 * workspace and vacancy.
 */
export async function importPandapeVacancies(input: {
  workspaceId: string;
  actorUserId: string;
  vacancies: readonly PandapeVacancy[];
  foldersByVacancy: ReadonlyMap<number, readonly PandapeVacancyFolder[]>;
  stageKinds: Readonly<Record<string, PandapeStageKind>>;
}): Promise<PandapeJobImportOutcome[]> {
  const existing = await importedPandapeJobs(
    input.workspaceId,
    input.vacancies.map((vacancy) => vacancy.idVacancy),
  );
  const outcomes: PandapeJobImportOutcome[] = [];
  for (const vacancy of input.vacancies) {
    const values = jobValuesFromVacancy(vacancy);
    const already = existing.get(vacancy.idVacancy);
    if (already) {
      outcomes.push({ idVacancy: vacancy.idVacancy, outcome: "skipped", ...already });
      continue;
    }
    const externalId = String(vacancy.idVacancy);
    try {
      const job = await createJobForApi({
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        values,
        options: {
          source: "dashboard",
          stages: planPipeline(input.foldersByVacancy.get(vacancy.idVacancy) ?? [], input.stageKinds),
          onCreated: async (tx, created) => {
            const [inserted] = await tx
              .insert(externalReferences)
              .values({
                workspaceId: input.workspaceId,
                source: PANDAPE_SOURCE,
                entity: JOB_ENTITY,
                externalId,
                entityId: created.id,
              })
              .onConflictDoNothing()
              .returning({ id: externalReferences.id });
            if (inserted) return;
            // Another run got here first, or the job it made was deleted.
            const [current] = await tx
              .select({ id: externalReferences.id, jobId: jobs.id, deletedAt: jobs.deletedAt })
              .from(externalReferences)
              .leftJoin(jobs, eq(jobs.id, externalReferences.entityId))
              .where(
                and(
                  eq(externalReferences.workspaceId, input.workspaceId),
                  eq(externalReferences.source, PANDAPE_SOURCE),
                  eq(externalReferences.entity, JOB_ENTITY),
                  eq(externalReferences.externalId, externalId),
                ),
              )
              .for("update", { of: externalReferences })
              .limit(1);
            if (current?.jobId && !current.deletedAt) throw new AlreadyImported(current.jobId);
            if (current) {
              await tx
                .update(externalReferences)
                .set({ entityId: created.id, createdAt: new Date() })
                .where(eq(externalReferences.id, current.id));
            }
          },
        },
      });
      outcomes.push({ idVacancy: vacancy.idVacancy, outcome: "created", jobId: job.id, title: job.title });
      await logAuditEvent({
        workspaceId: input.workspaceId,
        actorId: input.actorUserId,
        action: "job.imported",
        resourceType: "job",
        resourceId: job.id,
        metadata: { source: PANDAPE_SOURCE, externalId, status: values.status },
      });
    } catch (error) {
      if (error instanceof AlreadyImported) {
        outcomes.push({ idVacancy: vacancy.idVacancy, outcome: "skipped", jobId: error.jobId, title: values.title });
        continue;
      }
      log.error({ err: error, idVacancy: vacancy.idVacancy }, "Pandapé vacancy import failed");
      outcomes.push({ idVacancy: vacancy.idVacancy, outcome: "failed", title: values.title });
    }
  }
  return outcomes;
}
