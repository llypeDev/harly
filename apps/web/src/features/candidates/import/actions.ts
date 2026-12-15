"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { candidateImports, db } from "@harly/db";
import { isDemoMode } from "@harly/config";

import { getTranslations } from "@/i18n/server";
import {
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { createLogger } from "@/lib/logger";

import { fetchAshbyCandidateImportRows, AshbyImportError } from "./ashby";
import {
  fetchGreenhouseCandidateImportRows,
  GreenhouseImportError,
} from "./greenhouse";
import {
  IMPORT_DECISION_GROUPS,
  IMPORT_DECISIONS,
  IMPORT_ROW_FILTERS,
  type ImportRunSummary,
  type ImportRunView,
  type ImportSource,
} from "./import-types";
import { fetchJoinCandidateImportRows, JoinImportError } from "./join";
import { fetchLeverCandidateImportRows, LeverImportError } from "./lever";
import { providerErrorMessage } from "./provider-messages";
import {
  cancelImport,
  getImportView,
  listUnfinishedImports,
  processImportBatch,
  resolveImportActor,
  setImportDecisions,
  setImportUpdateExisting,
  stageCandidateImport,
  startImport,
  type StageImportResult,
} from "./service";
import {
  fetchWorkableCandidateImportRows,
  WorkableImportError,
} from "./workable";

const log = createLogger("candidate-import");

type Failure = { success: false; error: string };
export type StageImportActionResult = { success: true; importId: string } | Failure;

/** Zod messages are i18n ids; anything else passes through unchanged. */
async function issueMessage(message: string | undefined, fallbackId: string) {
  const t = await getTranslations("server.candidates.validation");
  if (!message) return t(fallbackId);
  return t.has(message) ? t(message) : message;
}

/** The session user as an importer into `jobId`, or a translated error. */
async function importer(jobId: string) {
  const t = await getTranslations("server.candidates.import");
  try {
    const context = await requireJobPermission("candidates:edit", jobId);
    const actor = await resolveImportActor(context.organization.id, context.user.id, jobId);
    if (!actor) return { ok: false, error: t("noPermissionToAddCandidates") } as const;
    return { ok: true, actor } as const;
  } catch (error) {
    log.warn({ err: error }, "candidate import permission failed");
    return { ok: false, error: t("noPermissionToAddCandidates") } as const;
  }
}

async function stageResult(result: StageImportResult): Promise<StageImportActionResult> {
  if (result.ok) return { success: true, importId: result.importId };
  const t = await getTranslations("server.candidates.import");
  const tv = await getTranslations("server.candidates.validation");
  switch (result.code) {
    case "jobNotFound":
      return { success: false, error: t("jobNotFound") };
    case "jobNotOpen":
      return { success: false, error: t("jobNotOpen") };
    case "noRows":
      return { success: false, error: tv("noRowsToImport") };
    case "tooManyRows":
      return { success: false, error: t("tooManyRows") };
    case "notAppendable":
      return { success: false, error: t("importNotEditable") };
  }
}

const csvSchema = z.object({
  jobId: z.uuid(),
  fileName: z.string().max(255).optional().nullable(),
  rows: z
    .array(
      z.object({
        rowNumber: z.number().int().min(1),
        values: z.record(z.string(), z.string()),
      }),
    )
    .min(1, "noRowsToImport")
    .max(500, "maxRowsPerImport"),
});

/**
 * Stages a mapped CSV file for review. Nothing is written to candidates until
 * the importer confirms the preview with `startCandidateImportAction`.
 */
export async function stageCsvImportAction(input: {
  jobId: string;
  fileName?: string | null;
  rows: { rowNumber: number; values: Record<string, string> }[];
}): Promise<StageImportActionResult> {
  const parsed = csvSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: await issueMessage(parsed.error.issues[0]?.message, "invalidImportData"),
    };
  }
  const access = await importer(parsed.data.jobId);
  if (!access.ok) return { success: false, error: access.error };
  try {
    return stageResult(
      await stageCandidateImport({
        actor: access.actor,
        jobId: parsed.data.jobId,
        source: "csv",
        fileName: parsed.data.fileName ?? null,
        rows: parsed.data.rows,
      }),
    );
  } catch (error) {
    log.error(error, "CSV import staging failed");
    const t = await getTranslations("server.candidates.import");
    return { success: false, error: t("importStageFailed") };
  }
}

const pandapeSchema = z.object({
  /** Fallback job for rows whose processes were not imported; null sends them to the pool. */
  jobId: z.uuid().nullable(),
  fileName: z.string().max(255).optional().nullable(),
  /** The import an earlier part of the same file created. */
  appendTo: z.uuid().nullable().optional(),
  rows: z
    .array(
      z.object({
        rowNumber: z.number().int().min(1),
        values: z.record(z.string(), z.string()),
      }),
    )
    .min(1, "noRowsToImport")
    .max(500, "maxRowsPerImport"),
});

/**
 * Stages one part (at most 500 rows) of a Pandapé candidate export. Rows are
 * routed to the jobs created from their Pandapé processes, so this needs
 * `candidates:edit` with access to every job.
 */
export async function stagePandapeImportAction(input: {
  jobId: string | null;
  fileName?: string | null;
  appendTo?: string | null;
  rows: { rowNumber: number; values: Record<string, string> }[];
}): Promise<StageImportActionResult> {
  const t = await getTranslations("server.candidates.import");
  const parsed = pandapeSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: await issueMessage(parsed.error.issues[0]?.message, "invalidImportData"),
    };
  }
  let actor;
  try {
    const context = await requirePermission("candidates:edit");
    actor = await resolveImportActor(context.organization.id, context.user.id, null);
  } catch {
    actor = null;
  }
  if (!actor) return { success: false, error: t("pandapeNeedsFullAccess") };
  try {
    const result = await stageCandidateImport({
      actor,
      jobId: parsed.data.jobId,
      source: "pandape",
      fileName: parsed.data.fileName ?? null,
      rows: parsed.data.rows,
      appendTo: parsed.data.appendTo ?? null,
    });
    if (!result.ok && result.code === "notAppendable") return { success: false, error: t("importNotEditable") };
    return stageResult(result);
  } catch (error) {
    log.error(error, "Pandapé import staging failed");
    return { success: false, error: t("importStageFailed") };
  }
}

type ProviderFetch = () => Promise<{
  rows: { rowNumber: number; values: Record<string, string> }[];
  skipped: number;
}>;

const PROVIDER_ERRORS = {
  greenhouse: { invalid: "invalidGreenhouseRequest", failed: "importFailedGreenhouse", error: GreenhouseImportError },
  workable: { invalid: "invalidWorkableRequest", failed: "importFailedWorkable", error: WorkableImportError },
  ashby: { invalid: "invalidAshbyRequest", failed: "importFailedAshby", error: AshbyImportError },
  lever: { invalid: "invalidLeverRequest", failed: "importFailedLever", error: LeverImportError },
  join: { invalid: "invalidJoinRequest", failed: "importFailedJoin", error: JoinImportError },
} as const;

/**
 * Fetches a provider's export and stages it for review. The credential is
 * used for this request only and is never written to the database or logs;
 * only the fetched rows are staged.
 */
async function stageProviderImport(
  source: Exclude<ImportSource, "csv" | "pandape">,
  jobId: unknown,
  credentialsValid: boolean,
  fetchRows: ProviderFetch,
): Promise<StageImportActionResult> {
  const t = await getTranslations("server.candidates.import");
  // The public demo makes no outbound calls with visitor-supplied keys.
  if (isDemoMode()) return { success: false, error: t("importDisabledInDemo") };
  const errors = PROVIDER_ERRORS[source];
  if (typeof jobId !== "string" || !z.uuid().safeParse(jobId).success || !credentialsValid) {
    return { success: false, error: t(errors.invalid) };
  }
  const access = await importer(jobId);
  if (!access.ok) return { success: false, error: access.error };
  try {
    const exported = await fetchRows();
    if (exported.rows.length === 0) {
      return {
        success: false,
        error: t("nothingToImportFromSource", { skipped: exported.skipped }),
      };
    }
    return stageResult(
      await stageCandidateImport({
        actor: access.actor,
        jobId,
        source,
        rows: exported.rows,
        skippedAtSource: exported.skipped,
      }),
    );
  } catch (error) {
    if (error instanceof errors.error) {
      return { success: false, error: await providerErrorMessage(error.message) };
    }
    log.error(error, `${source} candidate import failed`);
    return { success: false, error: t(errors.failed) };
  }
}

export async function stageGreenhouseImportAction(input: {
  jobId: string;
  apiKey: string;
}): Promise<StageImportActionResult> {
  return stageProviderImport("greenhouse", input.jobId, typeof input.apiKey === "string", () =>
    fetchGreenhouseCandidateImportRows(input.apiKey.trim()),
  );
}

export async function stageWorkableImportAction(input: {
  jobId: string;
  subdomain: string;
  apiToken: string;
}): Promise<StageImportActionResult> {
  return stageProviderImport(
    "workable",
    input.jobId,
    typeof input.subdomain === "string" && typeof input.apiToken === "string",
    () => fetchWorkableCandidateImportRows(input),
  );
}

export async function stageAshbyImportAction(input: {
  jobId: string;
  apiKey: string;
}): Promise<StageImportActionResult> {
  return stageProviderImport("ashby", input.jobId, typeof input.apiKey === "string", () =>
    fetchAshbyCandidateImportRows(input.apiKey),
  );
}

export async function stageLeverImportAction(input: {
  jobId: string;
  apiKey: string;
}): Promise<StageImportActionResult> {
  return stageProviderImport("lever", input.jobId, typeof input.apiKey === "string", () =>
    fetchLeverCandidateImportRows(input.apiKey),
  );
}

export async function stageJoinImportAction(input: {
  jobId: string;
  apiToken: string;
}): Promise<StageImportActionResult> {
  return stageProviderImport("join", input.jobId, typeof input.apiToken === "string", () =>
    fetchJoinCandidateImportRows(input.apiToken),
  );
}

// ---------------------------------------------------------------------------
// One import: review, start, continue, cancel
// ---------------------------------------------------------------------------

const importIdSchema = z.uuid();

/**
 * The session user's own import, with `candidates:edit` on its job checked
 * again on every call: an importer who lost access cannot keep going.
 */
async function ownImport(importId: unknown) {
  const t = await getTranslations("server.candidates.import");
  if (!importIdSchema.safeParse(importId).success) {
    return { ok: false, error: t("importNotFound") } as const;
  }
  let context;
  try {
    context = await requirePermission("candidates:edit");
  } catch {
    return { ok: false, error: t("noPermissionToAddCandidates") } as const;
  }
  const [run] = await db
    .select({ id: candidateImports.id, jobId: candidateImports.jobId })
    .from(candidateImports)
    .where(
      and(
        eq(candidateImports.id, importId as string),
        eq(candidateImports.workspaceId, context.organization.id),
        eq(candidateImports.createdById, context.user.id),
      ),
    )
    .limit(1);
  if (!run) return { ok: false, error: t("importNotFound") } as const;
  try {
    if (run.jobId) await requireJobPermission("candidates:edit", run.jobId);
    else if (!(await resolveImportActor(context.organization.id, context.user.id, null))) throw new Error("scope");
  } catch {
    return { ok: false, error: t("noPermissionToAddCandidates") } as const;
  }
  return {
    ok: true,
    workspaceId: context.organization.id,
    userId: context.user.id,
    importId: run.id,
  } as const;
}

function runRef(access: { workspaceId: string; userId: string; importId: string }) {
  return { workspaceId: access.workspaceId, userId: access.userId, importId: access.importId };
}

/** The session user's imports that still wait for review or are running. */
export async function listCandidateImportsAction(): Promise<ImportRunSummary[]> {
  try {
    const context = await requirePermission("candidates:edit");
    return await listUnfinishedImports(context.organization.id, context.user.id);
  } catch {
    return [];
  }
}

const viewSchema = z.object({
  importId: z.uuid(),
  filter: z.enum(IMPORT_ROW_FILTERS).optional(),
  offset: z.number().int().min(0).max(10_000).optional(),
});

export async function getCandidateImportAction(input: {
  importId: string;
  filter?: (typeof IMPORT_ROW_FILTERS)[number];
  offset?: number;
}): Promise<{ success: true; view: ImportRunView } | Failure> {
  const t = await getTranslations("server.candidates.import");
  const parsed = viewSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("importNotFound") };
  const access = await ownImport(parsed.data.importId);
  if (!access.ok) return { success: false, error: access.error };
  const view = await getImportView({ ...runRef(access), filter: parsed.data.filter, offset: parsed.data.offset });
  return view ? { success: true, view } : { success: false, error: t("importNotFound") };
}

const decisionSchema = z.object({
  importId: z.uuid(),
  decision: z.enum(IMPORT_DECISIONS),
  rowIds: z.array(z.uuid()).max(500).optional(),
  group: z.enum(IMPORT_DECISION_GROUPS).optional(),
});

export async function setCandidateImportDecisionAction(input: {
  importId: string;
  decision: (typeof IMPORT_DECISIONS)[number];
  rowIds?: string[];
  group?: (typeof IMPORT_DECISION_GROUPS)[number];
}): Promise<{ success: true; updated: number } | Failure> {
  const t = await getTranslations("server.candidates.import");
  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: t("importNotFound") };
  const access = await ownImport(parsed.data.importId);
  if (!access.ok) return { success: false, error: access.error };
  const result = await setImportDecisions({ ...runRef(access), ...parsed.data });
  if (!result.ok) {
    return {
      success: false,
      error: t(result.code === "notFound" ? "importNotFound" : "importNotEditable"),
    };
  }
  return { success: true, updated: result.updated };
}

export async function setCandidateImportUpdateExistingAction(input: {
  importId: string;
  updateExisting: boolean;
}): Promise<{ success: true } | Failure> {
  const t = await getTranslations("server.candidates.import");
  const access = await ownImport(input.importId);
  if (!access.ok) return { success: false, error: access.error };
  const result = await setImportUpdateExisting({
    ...runRef(access),
    updateExisting: input.updateExisting === true,
  });
  if (!result.ok) {
    return {
      success: false,
      error: t(result.code === "notFound" ? "importNotFound" : "importNotEditable"),
    };
  }
  return { success: true };
}

export async function startCandidateImportAction(input: {
  importId: string;
}): Promise<{ success: true } | Failure> {
  const t = await getTranslations("server.candidates.import");
  const access = await ownImport(input.importId);
  if (!access.ok) return { success: false, error: access.error };
  const result = await startImport(runRef(access));
  if (result.ok) return { success: true };
  const key =
    result.code === "notFound"
      ? "importNotFound"
      : result.code === "notEditable"
        ? "importNotEditable"
        : result.code;
  return { success: false, error: t(key) };
}

/**
 * Writes the next batch of a running import and returns its progress. The
 * drawer calls this in a loop while it is open; when it closes, the
 * `candidate-imports` worker continues.
 */
export async function continueCandidateImportAction(input: {
  importId: string;
}): Promise<{ success: true; busy: boolean; view: ImportRunView } | Failure> {
  const t = await getTranslations("server.candidates.import");
  const access = await ownImport(input.importId);
  if (!access.ok) return { success: false, error: access.error };
  const batch = await processImportBatch({
    importId: access.importId,
    maxRows: 25,
    timeBudgetMs: 8_000,
  });
  if (batch.processedNow > 0 || (batch.status && batch.status !== "running")) {
    revalidatePath("/dashboard/candidates");
    revalidatePath("/dashboard/pipeline");
  }
  const view = await getImportView({ ...runRef(access), filter: "problems" });
  if (!view) return { success: false, error: t("importNotFound") };
  return { success: true, busy: !batch.claimed && view.run.status === "running", view };
}

export async function cancelCandidateImportAction(input: {
  importId: string;
}): Promise<{ success: true } | Failure> {
  const t = await getTranslations("server.candidates.import");
  const access = await ownImport(input.importId);
  if (!access.ok) return { success: false, error: access.error };
  const result = await cancelImport(runRef(access));
  if (!result.ok) {
    return {
      success: false,
      error: t(result.code === "notFound" ? "importNotFound" : "importNotEditable"),
    };
  }
  revalidatePath("/dashboard/candidates");
  return { success: true };
}
