import "server-only";

import { randomUUID } from "node:crypto";

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import {
  activityEvents,
  applications,
  candidateDeletionJobs,
  candidateImportRows,
  candidateImports,
  candidates,
  db,
  dsarRequests,
  externalReferences,
  jobs,
  poolEntries,
  type CandidateImport,
} from "@harly/db";

import {
  createApplicationInTx,
  type ApplicationCreatedEffects,
} from "@/features/applications/create-application";
import { emailKeySql, folded } from "@/features/candidates/duplicate-candidates";
import {
  getActiveMemberPolicy,
  jobsAccessibleToMember,
  loadJobAccessTargets,
} from "@/features/jobs/member-access";
import { isJobOpenForApplications } from "@/features/jobs/visibility";
import {
  candidateScopeSql,
  isUnrestrictedScope,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { logAuditEvent } from "@/lib/audit-log";
import { createLogger } from "@/lib/logger";
import { createNotification } from "@/server/notify/inbox";

import {
  allowedImportDecisions,
  importApplicationSource,
  isImportSource,
  UNFINISHED_IMPORT_STATUSES,
  type ImportDecision,
  type ImportDecisionGroup,
  type ImportFailureCode,
  type ImportMatchReason,
  type ImportReviewRow,
  type ImportRowError,
  type ImportRowFilter,
  type ImportRowIssue,
  type ImportRowStatus,
  type ImportRunStatus,
  type ImportRunSummary,
  type ImportRunView,
  type ImportSource,
} from "./import-types";
import {
  analyzeImportRows,
  importIdentityKeys,
  type ExistingImportCandidate,
  type StagedRowInput,
} from "./matching";
import { importMergeChanges, importMergeCustomFields } from "./merge-row";
import {
  parseImportCustomFields,
  parseImportRow,
  stagedImportValues,
  type ParsedImportRow,
} from "./rows";
import { listCustomFieldDefinitions } from "@/features/custom-fields/data";
import type { CustomFieldDefinitionView } from "@/features/custom-fields/shared";

const log = createLogger("candidate-import");

/** Most rows one import may stage: the ATS cap; CSV files stop at 500. */
export const MAX_STAGED_ROWS = 5_000;
/** Rows per insert statement while staging (Postgres caps bind parameters). */
const INSERT_CHUNK = 500;
/** Rows per lookup query while matching. */
const MATCH_CHUNK = 1_000;
/** A processing lease older than this is abandoned and may be taken over. */
const LEASE_MS = 2 * 60_000;
/** The worker continues a running import only after this long without progress. */
export const WORKER_IDLE_MS = 30_000;
/** Unconfirmed imports expire, and their staged rows are deleted, after this. */
export const ABANDONED_AFTER_MS = 7 * 24 * 60 * 60_000;
/** Consecutive batches that may fail outright before the run fails. */
const MAX_FAILED_BATCHES = 5;
/** Rows of the review table sent per request. */
const REVIEW_PAGE_SIZE = 100;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ImportActor = WorkspaceSearchActor;

/**
 * The importer as an actor, or null when they may no longer import into the
 * job: an inactive member, a role without `candidates:edit`, or a job outside
 * their scope. The same rule as `requireJobPermission("candidates:edit")`,
 * for a user other than the current session (the worker acts for the creator).
 */
export async function resolveImportActor(
  workspaceId: string,
  userId: string | null,
  jobId: string | null,
): Promise<ImportActor | null> {
  if (!userId) return null;
  const policy = await getActiveMemberPolicy(workspaceId, userId);
  if (!policy || !policy.permissions.includes("candidates:edit")) return null;
  // A migration that routes rows to many jobs (or none, into the talent pool)
  // needs access to every job and every candidate.
  if (jobId === null) {
    if (!isUnrestrictedScope(policy.scope)) return null;
    return { workspaceId, userId, permissions: policy.permissions, scope: policy.scope };
  }
  const targets = await loadJobAccessTargets(workspaceId, [jobId]);
  const accessible = await jobsAccessibleToMember({
    workspaceId,
    userId,
    permission: "candidates:edit",
    targets,
  });
  if (!accessible.has(jobId)) return null;
  return { workspaceId, userId, permissions: policy.permissions, scope: policy.scope };
}

type JobState = { id: string; title: string } | { code: "jobNotFound" | "jobNotOpen" };

async function loadOpenJob(
  workspaceId: string,
  jobId: string,
  options: { migration?: boolean } = {},
): Promise<JobState> {
  const [job] = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      status: jobs.status,
      publishedAt: jobs.publishedAt,
      validThrough: jobs.validThrough,
      deletedAt: jobs.deletedAt,
    })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId)))
    .limit(1);
  if (!job || job.deletedAt) return { code: "jobNotFound" };
  // Drafts, closed and expired jobs take no applications, imported or not;
  // a migration (Pandapé) records history there and is the one exception.
  if (!options.migration && !isJobOpenForApplications(job)) return { code: "jobNotOpen" };
  return { id: job.id, title: job.title };
}

// ---------------------------------------------------------------------------
// Matching against the workspace
// ---------------------------------------------------------------------------

const phoneKeySql = sql`right(regexp_replace(coalesce(${candidates.phone}, ''), '\\D', '', 'g'), 8)`;
const linkedinKeySql = sql`lower(substring(${candidates.linkedinUrl} from 'linkedin\\.com/(?:in|pub)/([^/?#[:space:]]+)'))`;
const githubKeySql = sql`lower(substring(${candidates.githubUrl} from 'github\\.com/([^/?#[:space:]]+)'))`;
/** SQL twin of `fullNameKey`: folded name words, sorted, space-joined. */
const nameKeySql = sql`array_to_string(array(select w from unnest(regexp_split_to_array(${folded(
  sql`${candidates.firstName} || ' ' || ${candidates.lastName}`,
)}, '[^[:alnum:]]+')) as w where w <> '' order by w), ' ')`;

/**
 * Candidates that share an identity key with some row. Live candidates inside
 * the actor's scope are returned for every signal; any other candidate only
 * when it holds exactly a row's email, which the unique email index already
 * reveals, and then only its id and state are used.
 */
async function loadMatchCandidates(
  actor: ImportActor,
  rows: readonly ParsedImportRow[],
): Promise<ExistingImportCandidate[]> {
  const scope = candidateScopeSql(actor, candidates.id);
  const found = new Map<string, ExistingImportCandidate>();
  for (let start = 0; start < rows.length; start += MATCH_CHUNK) {
    const keys = importIdentityKeys(rows.slice(start, start + MATCH_CHUNK));
    const fuzzy: SQL[] = [];
    if (keys.emailKeys.length) fuzzy.push(inArray(emailKeySql(candidates.email), keys.emailKeys));
    if (keys.phoneKeys.length) fuzzy.push(inArray(phoneKeySql, keys.phoneKeys));
    if (keys.linkedins.length) fuzzy.push(inArray(linkedinKeySql, keys.linkedins));
    if (keys.githubs.length) fuzzy.push(inArray(githubKeySql, keys.githubs));
    if (keys.nameKeys.length) fuzzy.push(inArray(nameKeySql, keys.nameKeys));
    const anyMatch: SQL[] = [];
    if (keys.exactEmails.length) {
      anyMatch.push(inArray(sql`lower(${candidates.email})`, keys.exactEmails));
    }
    if (fuzzy.length) {
      anyMatch.push(and(isNull(candidates.deletedAt), scope, or(...fuzzy))!);
    }
    if (anyMatch.length === 0) continue;

    const result = await db
      .select({
        id: candidates.id,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        email: candidates.email,
        phone: candidates.phone,
        location: candidates.location,
        headline: candidates.headline,
        linkedinUrl: candidates.linkedinUrl,
        githubUrl: candidates.githubUrl,
        deletedAt: candidates.deletedAt,
        inScope: scope ? sql<boolean>`(${scope})` : sql<boolean>`true`,
      })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, actor.workspaceId),
          // A merged-away or anonymized profile is never anyone's match.
          isNull(candidates.mergedIntoId),
          isNull(candidates.anonymizedAt),
          or(...anyMatch),
        ),
      );
    for (const row of result) {
      found.set(row.id, {
        id: row.id,
        firstName: row.firstName,
        lastName: row.lastName,
        email: row.email,
        phone: row.phone,
        location: row.location,
        headline: row.headline,
        linkedinUrl: row.linkedinUrl,
        githubUrl: row.githubUrl,
        deleted: row.deletedAt !== null,
        inScope: Boolean(row.inScope),
      });
    }
  }
  return [...found.values()];
}

/** Matched candidates that already have a live application on the job. */
async function candidatesInJob(workspaceId: string, jobId: string, candidateIds: string[]) {
  const inJob = new Set<string>();
  for (let start = 0; start < candidateIds.length; start += MATCH_CHUNK) {
    const ids = candidateIds.slice(start, start + MATCH_CHUNK);
    const rows = await db
      .select({ candidateId: applications.candidateId })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.jobId, jobId),
          inArray(applications.candidateId, ids),
          inArray(applications.status, ["active", "hired"]),
        ),
      );
    for (const row of rows) inJob.add(row.candidateId);
  }
  return inJob;
}

// ---------------------------------------------------------------------------
// Staging
// ---------------------------------------------------------------------------

export type StageImportResult =
  | { ok: true; importId: string }
  | { ok: false; code: "jobNotFound" | "jobNotOpen" | "noRows" | "tooManyRows" | "notAppendable" };

/** Most rows a Pandapé migration import may hold across all its parts. */
export const MAX_MIGRATION_ROWS = 20_000;

/**
 * Pandapé rows name the processes they applied to (`meta:vacancies`); the jobs
 * this workspace created from those processes become the row's `meta:jobs`.
 * Looked up here, on the server, so a browser can't point rows at other jobs.
 */
async function resolveMigrationJobs(
  workspaceId: string,
  staged: Array<{ values: Record<string, string> }>,
) {
  const vacancyIds = [
    ...new Set(staged.flatMap((row) => (row.values["meta:vacancies"] ?? "").split(",").filter(Boolean))),
  ];
  const byVacancy = new Map<string, string>();
  for (let start = 0; start < vacancyIds.length; start += MATCH_CHUNK) {
    const rows = await db
      .select({ externalId: externalReferences.externalId, jobId: jobs.id })
      .from(externalReferences)
      .innerJoin(
        jobs,
        and(eq(jobs.id, externalReferences.entityId), eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt)),
      )
      .where(
        and(
          eq(externalReferences.workspaceId, workspaceId),
          eq(externalReferences.source, "pandape"),
          eq(externalReferences.entity, "job"),
          inArray(externalReferences.externalId, vacancyIds.slice(start, start + MATCH_CHUNK)),
        ),
      );
    for (const row of rows) byVacancy.set(row.externalId, row.jobId);
  }
  for (const row of staged) {
    const jobIds = [
      ...new Set((row.values["meta:vacancies"] ?? "").split(",").flatMap((id) => byVacancy.get(id) ?? [])),
    ];
    if (jobIds.length) row.values["meta:jobs"] = jobIds.join(",");
    else delete row.values["meta:jobs"];
  }
}

/**
 * A part of a large file: rows whose email already came in an earlier part of
 * the same import are duplicates within the file, like repeats inside a part.
 */
async function markEarlierDuplicates(
  importId: string,
  staged: Array<{ values: Record<string, string> }>,
  analyzed: Array<{ issue: ImportRowIssue | null; match: unknown; decision: ImportDecision }>,
) {
  const emails = [
    ...new Set(staged.map((row) => (row.values.email ?? "").trim().toLowerCase()).filter(Boolean)),
  ];
  if (emails.length === 0) return;
  const seen = new Set<string>();
  for (let start = 0; start < emails.length; start += MATCH_CHUNK) {
    const rows = await db
      .select({ email: sql<string>`lower(${candidateImportRows.payload}->>'email')` })
      .from(candidateImportRows)
      .where(
        and(
          eq(candidateImportRows.importId, importId),
          inArray(sql`lower(${candidateImportRows.payload}->>'email')`, emails.slice(start, start + MATCH_CHUNK)),
        ),
      );
    for (const row of rows) seen.add(row.email);
  }
  staged.forEach((row, index) => {
    const analysis = analyzed[index];
    if (!analysis || analysis.issue) return;
    if (seen.has((row.values.email ?? "").trim().toLowerCase())) {
      analysis.issue = "duplicateInFile";
      analysis.match = null;
      analysis.decision = "skip";
    }
  });
}

/**
 * Stages rows for review: validates each one, matches the whole set against
 * the workspace's candidates and stores the rows with their match and default
 * decision. Nothing is written to candidates or applications here.
 */
export async function stageCandidateImport(input: {
  actor: ImportActor;
  /** Null only for a Pandapé migration: rows name their jobs or join the pool. */
  jobId: string | null;
  source: ImportSource;
  fileName?: string | null;
  rows: readonly { rowNumber: number; values: Record<string, unknown> }[];
  skippedAtSource?: number;
  /** Adds the rows to this unconfirmed import of the same person (large files arrive in parts). */
  appendTo?: string | null;
}): Promise<StageImportResult> {
  const { actor } = input;
  const migration = input.source === "pandape";
  if (input.rows.length === 0) return { ok: false, code: "noRows" };
  if (input.rows.length > MAX_STAGED_ROWS) return { ok: false, code: "tooManyRows" };
  if (input.jobId === null && !migration) return { ok: false, code: "jobNotFound" };
  const job = input.jobId === null ? null : await loadOpenJob(actor.workspaceId, input.jobId, { migration });
  if (job && "code" in job) return { ok: false, code: job.code };
  let appendRun: CandidateImport | null = null;
  if (input.appendTo) {
    appendRun = await loadOwnRun(actor.workspaceId, actor.userId, input.appendTo);
    if (
      !appendRun ||
      appendRun.status !== "ready" ||
      appendRun.source !== input.source ||
      appendRun.jobId !== (job?.id ?? null)
    ) {
      return { ok: false, code: "notAppendable" };
    }
    if (appendRun.totalRows + input.rows.length > MAX_MIGRATION_ROWS) return { ok: false, code: "tooManyRows" };
  }

  // Row numbers identify rows in messages and must be unique per import.
  const numbers = new Set(input.rows.map((row) => row.rowNumber));
  const renumber = numbers.size !== input.rows.length;
  const customFieldDefinitions = await listCustomFieldDefinitions(actor.workspaceId, {
    entity: "candidate",
  });
  const staged = input.rows.map((row, index) => {
    const values = stagedImportValues(row.values);
    const parsed = parseImportRow(values);
    const customFields = parseImportCustomFields(values, customFieldDefinitions);
    return {
      rowNumber: renumber ? index + 1 : row.rowNumber,
      values,
      parsed: parsed.ok && customFields.ok ? parsed.value : null,
      issue: !parsed.ok ? parsed.issue : customFields.ok ? null : ("invalidCustomField" as const),
    } satisfies StagedRowInput & { values: Record<string, string> };
  });

  if (migration) await resolveMigrationJobs(actor.workspaceId, staged);
  const parsedRows = staged.flatMap((row) => (row.parsed ? [row.parsed] : []));
  const existing = await loadMatchCandidates(actor, parsedRows);
  const analyzed = analyzeImportRows(staged, existing);
  if (appendRun) await markEarlierDuplicates(appendRun.id, staged, analyzed);
  const matchedIds = [
    ...new Set(analyzed.flatMap((row) => (row.match ? [row.match.candidateId] : []))),
  ];
  const inJob = job ? await candidatesInJob(actor.workspaceId, job.id, matchedIds) : new Set<string>();

  const importId = await db.transaction(async (tx) => {
    const [run] = appendRun
      ? await tx
          .update(candidateImports)
          .set({
            totalRows: sql`${candidateImports.totalRows} + ${staged.length}`,
            updatedAt: new Date(),
          })
          .where(and(eq(candidateImports.id, appendRun.id), eq(candidateImports.status, "ready")))
          .returning({ id: candidateImports.id })
      : await tx
      .insert(candidateImports)
      .values({
        workspaceId: actor.workspaceId,
        createdById: actor.userId,
        jobId: job?.id ?? null,
        source: input.source,
        fileName: input.fileName?.slice(0, 255) || null,
        status: "ready",
        totalRows: staged.length,
        skippedAtSource: Math.max(0, input.skippedAtSource ?? 0),
      })
      .returning({ id: candidateImports.id });
    if (!run) throw new Error("Import could not be created.");
    for (let start = 0; start < staged.length; start += INSERT_CHUNK) {
      await tx.insert(candidateImportRows).values(
        staged.slice(start, start + INSERT_CHUNK).map((row, offset) => {
          const analysis = analyzed[start + offset]!;
          return {
            importId: run.id,
            workspaceId: actor.workspaceId,
            rowNumber: row.rowNumber,
            payload: row.values,
            issue: analysis.issue,
            matchCandidateId: analysis.match?.candidateId ?? null,
            matchConfidence: analysis.match?.confidence ?? null,
            matchReasons: analysis.match?.reasons ?? null,
            matchExactEmail: analysis.match?.exactEmail ?? false,
            matchInJob: analysis.match ? inJob.has(analysis.match.candidateId) : false,
            decision: analysis.decision,
          };
        }),
      );
    }
    return run.id;
  });
  return { ok: true, importId };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** The run, when `userId` created it in this workspace. Imports are personal. */
async function loadOwnRun(workspaceId: string, userId: string, importId: string) {
  const [run] = await db
    .select()
    .from(candidateImports)
    .where(
      and(
        eq(candidateImports.id, importId),
        eq(candidateImports.workspaceId, workspaceId),
        eq(candidateImports.createdById, userId),
      ),
    )
    .limit(1);
  return run ?? null;
}

async function summarize(run: CandidateImport, jobTitle?: string): Promise<ImportRunSummary> {
  const [plan] = await db
    .select({
      create: sql<number>`count(*) filter (where ${candidateImportRows.status} = 'pending' and ${candidateImportRows.decision} = 'create')::int`,
      merge: sql<number>`count(*) filter (where ${candidateImportRows.status} = 'pending' and ${candidateImportRows.decision} = 'merge')::int`,
      skip: sql<number>`count(*) filter (where ${candidateImportRows.status} = 'pending' and ${candidateImportRows.decision} = 'skip')::int`,
      strong: sql<number>`count(*) filter (where ${candidateImportRows.matchConfidence} = 'high')::int`,
      possible: sql<number>`count(*) filter (where ${candidateImportRows.matchConfidence} = 'medium')::int`,
      problems: sql<number>`count(*) filter (where ${candidateImportRows.issue} is not null)::int`,
      inJob: sql<number>`count(*) filter (where ${candidateImportRows.matchInJob})::int`,
    })
    .from(candidateImportRows)
    .where(eq(candidateImportRows.importId, run.id));
  let title = jobTitle;
  if (title === undefined && run.jobId) {
    const [job] = await db
      .select({ title: jobs.title })
      .from(jobs)
      .where(and(eq(jobs.id, run.jobId), eq(jobs.workspaceId, run.workspaceId)))
      .limit(1);
    title = job?.title ?? "";
  }
  title ??= "";
  return {
    id: run.id,
    source: isImportSource(run.source) ? run.source : "csv",
    jobId: run.jobId,
    jobTitle: title,
    fileName: run.fileName,
    status: run.status as ImportRunStatus,
    updateExisting: run.updateExisting,
    totalRows: run.totalRows,
    skippedAtSource: run.skippedAtSource,
    processedRows: run.processedRows,
    createdCount: run.createdCount,
    mergedCount: run.mergedCount,
    alreadyInJobCount: run.alreadyInJobCount,
    skippedCount: run.skippedCount,
    failedCount: run.failedCount,
    failureCode: (run.failureCode as ImportFailureCode | null) ?? null,
    createdAt: run.createdAt.toISOString(),
    plan: {
      create: Number(plan?.create ?? 0),
      merge: Number(plan?.merge ?? 0),
      skip: Number(plan?.skip ?? 0),
      strong: Number(plan?.strong ?? 0),
      possible: Number(plan?.possible ?? 0),
      problems: Number(plan?.problems ?? 0),
      inJob: Number(plan?.inJob ?? 0),
    },
  };
}

function filterSql(filter: ImportRowFilter): SQL | undefined {
  switch (filter) {
    case "attention":
      return or(
        isNotNull(candidateImportRows.issue),
        isNotNull(candidateImportRows.matchCandidateId),
        eq(candidateImportRows.status, "failed"),
      );
    case "strong":
      return eq(candidateImportRows.matchConfidence, "high");
    case "possible":
      return eq(candidateImportRows.matchConfidence, "medium");
    case "new":
      return and(isNull(candidateImportRows.matchCandidateId), isNull(candidateImportRows.issue));
    case "problems":
      return or(isNotNull(candidateImportRows.issue), eq(candidateImportRows.status, "failed"));
    case "all":
      return undefined;
  }
}

/** The importer's unfinished imports, newest first. */
export async function listUnfinishedImports(
  workspaceId: string,
  userId: string,
): Promise<ImportRunSummary[]> {
  const runs = await db
    .select({ run: candidateImports, jobTitle: jobs.title })
    .from(candidateImports)
    .leftJoin(jobs, eq(jobs.id, candidateImports.jobId))
    .where(
      and(
        eq(candidateImports.workspaceId, workspaceId),
        eq(candidateImports.createdById, userId),
        inArray(candidateImports.status, [...UNFINISHED_IMPORT_STATUSES]),
      ),
    )
    .orderBy(desc(candidateImports.createdAt))
    .limit(10);
  return Promise.all(runs.map(({ run, jobTitle }) => summarize(run, jobTitle ?? "")));
}

/** One import with a page of its rows, for the review and result screens. */
export async function getImportView(input: {
  workspaceId: string;
  userId: string;
  importId: string;
  filter?: ImportRowFilter;
  offset?: number;
}): Promise<ImportRunView | null> {
  const run = await loadOwnRun(input.workspaceId, input.userId, input.importId);
  if (!run) return null;
  // A match is shown only while the importer can still see that candidate.
  const actor = await resolveImportActor(run.workspaceId, input.userId, run.jobId);
  const matchScope = actor
    ? candidateScopeSql(actor, candidates.id)
    : sql`false`;
  const filter = input.filter ?? "attention";
  const where = and(eq(candidateImportRows.importId, run.id), filterSql(filter));
  const [rows, [total]] = await Promise.all([
    db
      .select({
        row: candidateImportRows,
        matchFirstName: candidates.firstName,
        matchLastName: candidates.lastName,
        matchEmail: candidates.email,
      })
      .from(candidateImportRows)
      .leftJoin(
        candidates,
        and(
          eq(candidates.id, candidateImportRows.matchCandidateId),
          eq(candidates.workspaceId, run.workspaceId),
          isNull(candidates.deletedAt),
          matchScope,
        ),
      )
      .where(where)
      .orderBy(asc(candidateImportRows.rowNumber))
      .limit(REVIEW_PAGE_SIZE)
      .offset(Math.max(0, input.offset ?? 0)),
    db.select({ value: sql<number>`count(*)::int` }).from(candidateImportRows).where(where),
  ]);

  const reviewRows: ImportReviewRow[] = rows.map(({ row, matchFirstName, matchLastName, matchEmail }) => {
    const payload = row.payload ?? {};
    const match =
      row.matchCandidateId && matchEmail !== null && row.matchConfidence
        ? {
            candidateId: row.matchCandidateId,
            name: `${matchFirstName ?? ""} ${matchLastName ?? ""}`.trim(),
            email: matchEmail,
            confidence: row.matchConfidence as "high" | "medium",
            reasons: (row.matchReasons ?? []) as ImportMatchReason[],
            exactEmail: row.matchExactEmail,
            inJob: row.matchInJob,
          }
        : null;
    return {
      id: row.id,
      rowNumber: row.rowNumber,
      firstName: payload.firstName ?? "",
      lastName: payload.lastName ?? "",
      email: payload.email ?? "",
      issue: (row.issue as ImportRowIssue | null) ?? null,
      match,
      decision: row.decision as ImportDecision,
      allowed: allowedImportDecisions(row),
      status: row.status as ImportRowStatus,
      errorCode: (row.errorCode as ImportRowError | null) ?? null,
    };
  });

  return {
    run: await summarize(run),
    filter,
    rows: reviewRows,
    filterTotal: Number(total?.value ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

/** SQL form of `allowedImportDecisions`, so bulk updates never break a rule. */
function decisionAllowedSql(decision: ImportDecision): SQL | undefined {
  if (decision === "skip") return undefined;
  if (decision === "merge") {
    return and(isNull(candidateImportRows.issue), isNotNull(candidateImportRows.matchCandidateId));
  }
  return and(isNull(candidateImportRows.issue), eq(candidateImportRows.matchExactEmail, false));
}

function groupSql(group: ImportDecisionGroup): SQL | undefined {
  if (group === "strong") return eq(candidateImportRows.matchConfidence, "high");
  if (group === "possible") return eq(candidateImportRows.matchConfidence, "medium");
  return and(isNull(candidateImportRows.matchCandidateId), isNull(candidateImportRows.issue));
}

/**
 * Sets the decision for some rows (by id) or a whole group. Rows the decision
 * does not apply to keep theirs. Only while the import is awaiting review.
 */
export async function setImportDecisions(input: {
  workspaceId: string;
  userId: string;
  importId: string;
  decision: ImportDecision;
  rowIds?: readonly string[];
  group?: ImportDecisionGroup;
}): Promise<{ ok: true; updated: number } | { ok: false; code: "notFound" | "notEditable" }> {
  const run = await loadOwnRun(input.workspaceId, input.userId, input.importId);
  if (!run) return { ok: false, code: "notFound" };
  if (run.status !== "ready") return { ok: false, code: "notEditable" };
  const target =
    input.rowIds && input.rowIds.length > 0
      ? inArray(candidateImportRows.id, [...input.rowIds])
      : input.group
        ? groupSql(input.group)
        : sql`false`;
  const updated = await db
    .update(candidateImportRows)
    .set({ decision: input.decision, updatedAt: new Date() })
    .where(
      and(
        eq(candidateImportRows.importId, run.id),
        eq(candidateImportRows.status, "pending"),
        target,
        decisionAllowedSql(input.decision),
      ),
    )
    .returning({ id: candidateImportRows.id });
  await db
    .update(candidateImports)
    .set({ updatedAt: new Date() })
    .where(eq(candidateImports.id, run.id));
  return { ok: true, updated: updated.length };
}

export async function setImportUpdateExisting(input: {
  workspaceId: string;
  userId: string;
  importId: string;
  updateExisting: boolean;
}): Promise<{ ok: true } | { ok: false; code: "notFound" | "notEditable" }> {
  const run = await loadOwnRun(input.workspaceId, input.userId, input.importId);
  if (!run) return { ok: false, code: "notFound" };
  if (run.status !== "ready") return { ok: false, code: "notEditable" };
  await db
    .update(candidateImports)
    .set({ updateExisting: input.updateExisting, updatedAt: new Date() })
    .where(eq(candidateImports.id, run.id));
  return { ok: true };
}

function auditCounts(run: CandidateImport) {
  return {
    source: run.source,
    jobId: run.jobId,
    totalRows: run.totalRows,
    skippedAtSource: run.skippedAtSource,
    created: run.createdCount,
    merged: run.mergedCount,
    alreadyInJob: run.alreadyInJobCount,
    skipped: run.skippedCount,
    failed: run.failedCount,
  };
}

/** Confirms the reviewed import: from here rows are written in batches. */
export async function startImport(input: {
  workspaceId: string;
  userId: string;
  importId: string;
}): Promise<{ ok: true } | { ok: false; code: "notFound" | "notEditable" | "jobNotFound" | "jobNotOpen" }> {
  const run = await loadOwnRun(input.workspaceId, input.userId, input.importId);
  if (!run) return { ok: false, code: "notFound" };
  if (run.status === "running") return { ok: true };
  if (run.status !== "ready") return { ok: false, code: "notEditable" };
  const job = run.jobId
    ? await loadOpenJob(run.workspaceId, run.jobId, { migration: run.source === "pandape" })
    : null;
  if (job && "code" in job) return { ok: false, code: job.code };
  const now = new Date();
  const [started] = await db
    .update(candidateImports)
    .set({ status: "running", confirmedAt: now, updatedAt: now })
    .where(and(eq(candidateImports.id, run.id), eq(candidateImports.status, "ready")))
    .returning();
  if (!started) return { ok: false, code: "notEditable" };
  const summary = await summarize(started, job?.title ?? "");
  await logAuditEvent({
    workspaceId: run.workspaceId,
    actorId: input.userId,
    action: "candidate_import.started",
    resourceType: "candidate_import",
    resourceId: run.id,
    metadata: {
      ...auditCounts(started),
      toCreate: summary.plan.create,
      toMerge: summary.plan.merge,
      toSkip: summary.plan.skip,
      updateExisting: started.updateExisting,
    },
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Ending a run
// ---------------------------------------------------------------------------

/**
 * Deletes what the run no longer needs: written and skipped rows go, problem
 * and failed rows stay only as a row number and a code for the result screen.
 * No imported value survives the run.
 */
async function purgeStagedRows(importId: string) {
  await db
    .delete(candidateImportRows)
    .where(
      and(
        eq(candidateImportRows.importId, importId),
        isNull(candidateImportRows.issue),
        ne(candidateImportRows.status, "failed"),
      ),
    );
  await db
    .update(candidateImportRows)
    .set({ payload: null, matchCandidateId: null, matchReasons: null, updatedAt: new Date() })
    .where(eq(candidateImportRows.importId, importId));
  await db
    .update(candidateImports)
    .set({ purgedAt: new Date() })
    .where(eq(candidateImports.id, importId));
}

async function finishRun(
  run: CandidateImport,
  status: Extract<ImportRunStatus, "completed" | "failed" | "cancelled" | "expired">,
  options: { failureCode?: ImportFailureCode; actorId?: string | null; notify?: boolean } = {},
): Promise<CandidateImport | null> {
  const now = new Date();
  const [ended] = await db
    .update(candidateImports)
    .set({
      status,
      failureCode: options.failureCode ?? null,
      completedAt: now,
      lockedAt: null,
      lockedBy: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(candidateImports.id, run.id),
        inArray(candidateImports.status, [...UNFINISHED_IMPORT_STATUSES]),
      ),
    )
    .returning();
  if (!ended) return null;
  await purgeStagedRows(run.id);
  await logAuditEvent({
    workspaceId: run.workspaceId,
    actorId: options.actorId ?? undefined,
    action: `candidate_import.${status}`,
    resourceType: "candidate_import",
    resourceId: run.id,
    severity: status === "failed" ? "warning" : "info",
    metadata: { ...auditCounts(ended), failureCode: options.failureCode ?? null },
  });
  if (options.notify && run.createdById && (status === "completed" || status === "failed")) {
    const [job] = run.jobId
      ? await db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, run.jobId)).limit(1)
      : [];
    const values = {
      job: job?.title ?? "",
      created: ended.createdCount,
      merged: ended.mergedCount,
      failed: ended.failedCount,
    };
    await createNotification({
      workspaceId: run.workspaceId,
      recipientIds: [run.createdById],
      type: status === "completed" ? "candidate_import.completed" : "candidate_import.failed",
      title:
        status === "completed"
          ? `Candidate import finished for ${values.job}`
          : `Candidate import stopped for ${values.job}`,
      body: `${values.created} added, ${values.merged} merged, ${values.failed} failed.`,
      href: run.jobId ? `/dashboard/jobs/${run.jobId}` : "/dashboard/candidates",
      copy: {
        key: status === "completed" ? "candidateImportCompleted" : "candidateImportFailed",
        values,
      },
      dedupeKey: `candidate-import:${run.id}`,
    }).catch((error) => log.error(error, "candidate import notification failed"));
  }
  return ended;
}

export async function cancelImport(input: {
  workspaceId: string;
  userId: string;
  importId: string;
}): Promise<{ ok: true } | { ok: false; code: "notFound" | "notEditable" }> {
  const run = await loadOwnRun(input.workspaceId, input.userId, input.importId);
  if (!run) return { ok: false, code: "notFound" };
  const ended = await finishRun(run, "cancelled", { actorId: input.userId });
  return ended ? { ok: true } : { ok: false, code: "notEditable" };
}

// ---------------------------------------------------------------------------
// Processing
// ---------------------------------------------------------------------------

/** Ends a whole run: the job closed, lost its entry stage, or similar. */
class RunStop extends Error {
  constructor(readonly code: ImportFailureCode) {
    super(code);
  }
}

/** Fails one row; its transaction rolls back. */
class RowFailure extends Error {
  constructor(readonly code: ImportRowError) {
    super(code);
  }
}

type RowOutcome =
  | { kind: "done" }
  | { kind: Extract<ImportRowStatus, "imported" | "merged" | "already_in_job">; effects?: ApplicationCreatedEffects[] };

const MERGE_TARGET_COLUMNS = {
  id: candidates.id,
  firstName: candidates.firstName,
  lastName: candidates.lastName,
  email: candidates.email,
  phone: candidates.phone,
  address: candidates.address,
  location: candidates.location,
  linkedinUrl: candidates.linkedinUrl,
  githubUrl: candidates.githubUrl,
  websiteUrl: candidates.websiteUrl,
  avatarUrl: candidates.avatarUrl,
  headline: candidates.headline,
  summary: candidates.summary,
  timezone: candidates.timezone,
  preferredEmailLocale: candidates.preferredEmailLocale,
  experienceYears: candidates.experienceYears,
  skills: candidates.skills,
  educationEntries: candidates.educationEntries,
  experienceEntries: candidates.experienceEntries,
  customFields: candidates.customFields,
};

function counterFor(status: ImportRowStatus) {
  switch (status) {
    case "imported":
      return { createdCount: sql`${candidateImports.createdCount} + 1` };
    case "merged":
      return { mergedCount: sql`${candidateImports.mergedCount} + 1` };
    case "already_in_job":
      return { alreadyInJobCount: sql`${candidateImports.alreadyInJobCount} + 1` };
    case "skipped":
      return { skippedCount: sql`${candidateImports.skippedCount} + 1` };
    case "failed":
      return { failedCount: sql`${candidateImports.failedCount} + 1` };
    default:
      return {};
  }
}

/** Records a row's outcome and the run's counters together. */
async function recordRow(
  executor: Tx | typeof db,
  run: CandidateImport,
  rowId: string,
  status: ImportRowStatus,
  extra: { candidateId?: string | null; errorCode?: ImportRowError | null } = {},
) {
  const now = new Date();
  const [row] = await executor
    .update(candidateImportRows)
    .set({
      status,
      candidateId: extra.candidateId ?? null,
      errorCode: extra.errorCode ?? null,
      updatedAt: now,
    })
    .where(and(eq(candidateImportRows.id, rowId), eq(candidateImportRows.status, "pending")))
    .returning({ id: candidateImportRows.id });
  if (!row) return false;
  await executor
    .update(candidateImports)
    .set({
      ...counterFor(status),
      processedRows: sql`${candidateImports.processedRows} + 1`,
      updatedAt: now,
    })
    .where(eq(candidateImports.id, run.id));
  return true;
}

/**
 * A Pandapé row's applications: one in each job made from a process it applied
 * to (entry stage, original date, the channel it came through as source). With
 * no such job it goes to the import's fallback job, or else the talent pool.
 */
async function writeMigrationApplications(
  tx: Tx,
  run: CandidateImport,
  actor: ImportActor,
  row: typeof candidateImportRows.$inferSelect,
  candidateId: string,
  status: "imported" | "merged",
): Promise<RowOutcome> {
  const payload = (row.payload ?? {}) as Record<string, string>;
  const routed = (payload["meta:jobs"] ?? "").split(",").filter(Boolean);
  const targets = routed.length ? routed : run.jobId ? [run.jobId] : [];
  const appliedAt = payload["meta:appliedAt"] ? new Date(`${payload["meta:appliedAt"]}T12:00:00Z`) : null;
  const source = payload["meta:source"] || importApplicationSource("pandape");
  const effects: ApplicationCreatedEffects[] = [];
  let created = 0;
  for (const jobId of targets) {
    const result = await createApplicationInTx(tx, {
      workspaceId: run.workspaceId,
      jobId,
      channel: "migration",
      source,
      appliedAt: appliedAt && Number.isFinite(appliedAt.getTime()) ? appliedAt : null,
      candidate: { kind: "existing", candidateId },
      actorUserId: run.createdById,
    });
    if (result.ok) {
      created += 1;
      effects.push(result.effects);
      continue;
    }
    // A job deleted since staging, or one already holding this candidate, is
    // passed over; the other jobs of the row still get their application.
    if (result.code === "alreadyApplied" || result.code === "jobNotFound") continue;
    if (result.code === "notAccepting") throw new RowFailure("importRowFailed");
    throw new RowFailure("importRowFailed");
  }
  if (targets.length === 0) {
    await tx
      .insert(poolEntries)
      .values({ workspaceId: run.workspaceId, candidateId, addedById: actor.userId, source: "imported" })
      .onConflictDoNothing();
  }
  if (targets.length > 0 && created === 0) {
    await recordRow(tx, run, row.id, "already_in_job", { candidateId });
    return { kind: "already_in_job" };
  }
  await recordRow(tx, run, row.id, status, { candidateId });
  return { kind: status, effects };
}

/** Writes one row in its own transaction: one bad row never rolls back the rest. */
async function processRow(
  run: CandidateImport,
  actor: ImportActor,
  row: typeof candidateImportRows.$inferSelect,
  customFieldDefinitions: CustomFieldDefinitionView[],
): Promise<RowOutcome> {
  const parsed = parseImportRow(row.payload);
  const customFields = parseImportCustomFields(row.payload, customFieldDefinitions);
  if (row.decision === "skip" || row.issue || !parsed.ok || !customFields.ok) {
    await recordRow(db, run, row.id, "skipped");
    return { kind: "done" };
  }
  const values = parsed.value;

  try {
    return await db.transaction(async (tx): Promise<RowOutcome> => {
      const [current] = await tx
        .select({ status: candidateImportRows.status })
        .from(candidateImportRows)
        .where(eq(candidateImportRows.id, row.id))
        .for("update");
      if (!current || current.status !== "pending") return { kind: "done" };

      // The workspace may have changed since the preview: a live profile with
      // this exact email always wins, and a live one is preferred to a trashed one.
      const [sameEmail] = await tx
        .select({ id: candidates.id, deletedAt: candidates.deletedAt })
        .from(candidates)
        .where(
          and(
            eq(candidates.workspaceId, run.workspaceId),
            sql`lower(${candidates.email}) = ${values.email}`,
          ),
        )
        .orderBy(sql`${candidates.deletedAt} is not null`, asc(candidates.createdAt))
        .limit(1);

      let targetId: string | null = null;
      if (sameEmail && !sameEmail.deletedAt) targetId = sameEmail.id;
      else if (row.decision === "merge") targetId = row.matchCandidateId;
      else if (sameEmail?.deletedAt) throw new RowFailure("candidateInTrash");

      let candidateId: string;
      let status: "imported" | "merged";
      if (targetId) {
        const scope = candidateScopeSql(actor, candidates.id);
        const [target] = await tx
          .select(MERGE_TARGET_COLUMNS)
          .from(candidates)
          .where(
            and(
              eq(candidates.workspaceId, run.workspaceId),
              eq(candidates.id, targetId),
              isNull(candidates.deletedAt),
              isNull(candidates.mergedIntoId),
              isNull(candidates.anonymizedAt),
              scope,
            ),
          )
          .for("update")
          .limit(1);
        if (!target) {
          throw new RowFailure(targetId === sameEmail?.id ? "existsOutsideScope" : "matchUnavailable");
        }
        // A profile with an erasure or privacy request in progress gets no new data.
        const [blocked] = await tx
          .select({ id: candidateDeletionJobs.id })
          .from(candidateDeletionJobs)
          .where(
            and(
              eq(candidateDeletionJobs.workspaceId, run.workspaceId),
              eq(candidateDeletionJobs.candidateId, target.id),
              ne(candidateDeletionJobs.status, "completed"),
            ),
          )
          .limit(1);
        const [openRequest] = await tx
          .select({ id: dsarRequests.id })
          .from(dsarRequests)
          .where(
            and(
              eq(dsarRequests.workspaceId, run.workspaceId),
              eq(dsarRequests.candidateId, target.id),
              inArray(dsarRequests.status, ["pending", "processing", "blocked"]),
            ),
          )
          .limit(1);
        if (blocked || openRequest) throw new RowFailure("candidateBeingDeleted");

        const changes = importMergeChanges(target, values, run.updateExisting);
        const mergedCustomFields = importMergeCustomFields(
          target.customFields,
          customFields.values,
          run.updateExisting,
        );
        if (Object.keys(changes).length > 0 || mergedCustomFields) {
          await tx
            .update(candidates)
            .set({
              ...(changes as Partial<typeof candidates.$inferInsert>),
              ...(mergedCustomFields ? { customFields: mergedCustomFields } : {}),
              updatedAt: new Date(),
            })
            .where(eq(candidates.id, target.id));
          await tx.insert(activityEvents).values({
            workspaceId: run.workspaceId,
            actorId: run.createdById,
            entityType: "candidate",
            entityId: target.id,
            type: "candidate.updated",
            metadata: {
              candidateName: `${(changes.firstName as string | undefined) ?? target.firstName} ${(changes.lastName as string | undefined) ?? target.lastName}`,
              source: importApplicationSource(isImportSource(run.source) ? run.source : "csv"),
              fields: [...Object.keys(changes), ...(mergedCustomFields ? ["customFields"] : [])],
            },
          });
        }
        candidateId = target.id;
        status = "merged";
      } else {
        const [inserted] = await tx
          .insert(candidates)
          .values({
            workspaceId: run.workspaceId,
            firstName: values.firstName,
            lastName: values.lastName,
            email: values.email,
            phone: values.phone,
            address: values.address,
            location: values.location,
            linkedinUrl: values.linkedinUrl,
            githubUrl: values.githubUrl,
            websiteUrl: values.websiteUrl,
            headline: values.headline,
            summary: values.summary,
            skills: values.skills,
            educationEntries: values.educationEntries,
            experienceEntries: values.experienceEntries,
            customFields: customFields.values,
          })
          .returning({ id: candidates.id });
        if (!inserted) throw new RowFailure("importRowFailed");
        candidateId = inserted.id;
        status = "imported";
      }

      if (run.source === "pandape") {
        return writeMigrationApplications(tx, run, actor, row, candidateId, status);
      }
      if (!run.jobId) throw new RunStop("jobNotFound");
      const created = await createApplicationInTx(tx, {
        workspaceId: run.workspaceId,
        jobId: run.jobId,
        channel: "csv_import",
        source: importApplicationSource(isImportSource(run.source) ? run.source : "csv"),
        candidate: { kind: "existing", candidateId },
        actorUserId: run.createdById,
      });
      if (!created.ok) {
        if (created.code === "alreadyApplied") {
          await recordRow(tx, run, row.id, "already_in_job", { candidateId });
          return { kind: "already_in_job" };
        }
        if (created.code === "jobNotFound") throw new RunStop("jobNotFound");
        if (created.code === "jobNotOpen") throw new RunStop("jobNotOpen");
        if (created.code === "notAccepting") throw new RunStop("noOpenPipelineStage");
        throw new RowFailure("importRowFailed");
      }
      await recordRow(tx, run, row.id, status, { candidateId });
      return { kind: status, effects: [created.effects] };
    });
  } catch (error) {
    if (error instanceof RunStop) throw error;
    const code = error instanceof RowFailure ? error.code : "importRowFailed";
    if (!(error instanceof RowFailure)) log.error(error, "candidate import row failed");
    await recordRow(db, run, row.id, "failed", { errorCode: code });
    return { kind: "done" };
  }
}

/** Takes the processing lease, or null when someone else holds it. */
async function claimRun(importId: string, workerId: string, idleMs?: number) {
  const now = new Date();
  const [run] = await db
    .update(candidateImports)
    .set({ lockedAt: now, lockedBy: workerId })
    .where(
      and(
        eq(candidateImports.id, importId),
        eq(candidateImports.status, "running"),
        or(
          isNull(candidateImports.lockedAt),
          lt(candidateImports.lockedAt, new Date(now.getTime() - LEASE_MS)),
        ),
        idleMs ? lt(candidateImports.updatedAt, new Date(now.getTime() - idleMs)) : undefined,
      ),
    )
    .returning();
  return run ?? null;
}

export type ProcessBatchResult = {
  /** False when another process holds the import; nothing was done. */
  claimed: boolean;
  status: ImportRunStatus | null;
  processedNow: number;
};

/**
 * Writes the next confirmed rows of a running import, up to `maxRows` or the
 * time budget, then releases the lease. Every row is written exactly once:
 * its status changes in the same transaction as the candidate and the
 * application. Called by the drawer while it is open and by the
 * `candidate-imports` worker otherwise; both act as the import's creator and
 * re-check their access first.
 */
export async function processImportBatch(input: {
  importId: string;
  workerId?: string;
  maxRows?: number;
  timeBudgetMs?: number;
  /** Worker only: leave imports that made progress within this window alone. */
  idleMs?: number;
  /** Worker only: tell the creator when the import ends. */
  notify?: boolean;
}): Promise<ProcessBatchResult> {
  const workerId = input.workerId ?? `candidate-import:${randomUUID()}`;
  const run = await claimRun(input.importId, workerId, input.idleMs);
  if (!run) return { claimed: false, status: null, processedNow: 0 };

  const deadline = Date.now() + (input.timeBudgetMs ?? 10_000);
  const maxRows = input.maxRows ?? 25;
  let processedNow = 0;
  let customFieldDefinitions: CustomFieldDefinitionView[] | undefined;
  try {
    const actor = await resolveImportActor(run.workspaceId, run.createdById, run.jobId);
    if (!actor) {
      const ended = await finishRun(run, "failed", { failureCode: "creatorLostAccess", notify: input.notify });
      return { claimed: true, status: (ended?.status as ImportRunStatus) ?? "failed", processedNow };
    }
    const job = run.jobId
      ? await loadOpenJob(run.workspaceId, run.jobId, { migration: run.source === "pandape" })
      : null;
    if (job && "code" in job) {
      const ended = await finishRun(run, "failed", {
        failureCode: job.code,
        actorId: run.createdById,
        notify: input.notify,
      });
      return { claimed: true, status: (ended?.status as ImportRunStatus) ?? "failed", processedNow };
    }

    let reachedEnd = false;
    while (processedNow < maxRows && Date.now() < deadline) {
      // Cancelled meanwhile: stop at once.
      const [state] = await db
        .select({ status: candidateImports.status })
        .from(candidateImports)
        .where(eq(candidateImports.id, run.id));
      if (state?.status !== "running") {
        return { claimed: true, status: (state?.status as ImportRunStatus) ?? null, processedNow };
      }
      const pending = await db
        .select()
        .from(candidateImportRows)
        .where(and(eq(candidateImportRows.importId, run.id), eq(candidateImportRows.status, "pending")))
        .orderBy(asc(candidateImportRows.rowNumber))
        .limit(Math.min(10, maxRows - processedNow));
      if (pending.length === 0) {
        reachedEnd = true;
        break;
      }
      customFieldDefinitions ??= await listCustomFieldDefinitions(run.workspaceId, {
        entity: "candidate",
      });
      for (const row of pending) {
        const outcome = await processRow(run, actor, row, customFieldDefinitions);
        processedNow += 1;
        // Events, webhooks and the usual follow-up work, now that the row is stored.
        if ("effects" in outcome && outcome.effects) {
          for (const effects of outcome.effects) {
            await effects.run().catch((error) => log.error(error, "import row effects failed"));
          }
        }
      }
    }

    if (reachedEnd) {
      const ended = await finishRun(run, "completed", { actorId: run.createdById, notify: input.notify });
      return { claimed: true, status: (ended?.status as ImportRunStatus) ?? "completed", processedNow };
    }
    await db
      .update(candidateImports)
      .set({ lockedAt: null, lockedBy: null, attempts: 0, lastError: null, updatedAt: new Date() })
      .where(and(eq(candidateImports.id, run.id), eq(candidateImports.lockedBy, workerId)));
    return { claimed: true, status: "running", processedNow };
  } catch (error) {
    if (error instanceof RunStop) {
      const ended = await finishRun(run, "failed", {
        failureCode: error.code,
        actorId: run.createdById,
        notify: input.notify,
      });
      return { claimed: true, status: (ended?.status as ImportRunStatus) ?? "failed", processedNow };
    }
    log.error(error, "candidate import batch failed");
    const [updated] = await db
      .update(candidateImports)
      .set({
        lockedAt: null,
        lockedBy: null,
        attempts: sql`${candidateImports.attempts} + 1`,
        lastError: error instanceof Error ? error.message.slice(0, 500) : "Unknown error",
        updatedAt: new Date(),
      })
      .where(and(eq(candidateImports.id, run.id), eq(candidateImports.lockedBy, workerId)))
      .returning();
    if (updated && updated.attempts >= MAX_FAILED_BATCHES) {
      await finishRun(updated, "failed", {
        failureCode: "processingFailed",
        actorId: run.createdById,
        notify: input.notify,
      });
      return { claimed: true, status: "failed", processedNow };
    }
    return { claimed: true, status: "running", processedNow };
  }
}

/**
 * The worker's pass: expire imports left unconfirmed for a week (deleting
 * their staged rows), then continue running imports nobody is driving.
 */
export async function runCandidateImportWorker(input: {
  workerId: string;
  timeBudgetMs: number;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const stale = await db
    .select()
    .from(candidateImports)
    .where(
      and(
        eq(candidateImports.status, "ready"),
        lt(candidateImports.updatedAt, new Date(now.getTime() - ABANDONED_AFTER_MS)),
      ),
    )
    .limit(50);
  let expired = 0;
  for (const run of stale) {
    if (await finishRun(run, "expired")) expired += 1;
  }

  const deadline = Date.now() + input.timeBudgetMs;
  const due = await db
    .select({ id: candidateImports.id })
    .from(candidateImports)
    .where(
      and(
        eq(candidateImports.status, "running"),
        lt(candidateImports.updatedAt, new Date(now.getTime() - WORKER_IDLE_MS)),
        or(
          isNull(candidateImports.lockedAt),
          lt(candidateImports.lockedAt, new Date(now.getTime() - LEASE_MS)),
        ),
      ),
    )
    .orderBy(asc(candidateImports.updatedAt))
    .limit(10);

  let continued = 0;
  let rows = 0;
  let completed = 0;
  let failed = 0;
  for (const { id } of due) {
    let budget = deadline - Date.now();
    let idleMs: number | undefined = WORKER_IDLE_MS;
    while (budget > 1_000) {
      const result = await processImportBatch({
        importId: id,
        workerId: input.workerId,
        maxRows: 500,
        timeBudgetMs: budget,
        idleMs,
        notify: true,
      });
      if (!result.claimed) break;
      if (idleMs) continued += 1;
      // Once this worker has taken an import over, it keeps it while time allows.
      idleMs = undefined;
      rows += result.processedNow;
      if (result.status === "completed") completed += 1;
      if (result.status === "failed") failed += 1;
      if (result.status !== "running" || result.processedNow === 0) break;
      budget = deadline - Date.now();
    }
    if (Date.now() >= deadline) break;
  }
  return { expired, continued, rows, completed, failed };
}

/**
 * Safety net for a run that ended without its rows being purged (a crash
 * between the two steps): deletes the staged values of ended runs.
 */
export async function purgeEndedImports(limit = 50) {
  const ended = await db
    .select({ id: candidateImports.id })
    .from(candidateImports)
    .where(
      and(
        inArray(candidateImports.status, ["completed", "failed", "cancelled", "expired"]),
        isNull(candidateImports.purgedAt),
      ),
    )
    .limit(limit);
  for (const run of ended) await purgeStagedRows(run.id);
  return ended.length;
}
