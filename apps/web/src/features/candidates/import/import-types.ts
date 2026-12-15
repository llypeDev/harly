/**
 * Client-safe shapes shared by the import drawer, the server actions and the
 * import service. No server imports.
 */

export const IMPORT_SOURCES = [
  "csv",
  "greenhouse",
  "workable",
  "ashby",
  "lever",
  "join",
  "pandape",
] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

export function isImportSource(value: unknown): value is ImportSource {
  return (IMPORT_SOURCES as readonly unknown[]).includes(value);
}

/**
 * The `applications.source` an import records: CSV keeps its historic
 * `csv_import`, the ATS sources record the provider (`greenhouse_import`…), so
 * reports can tell where a migrated candidate came from.
 */
export function importApplicationSource(source: ImportSource): string {
  return `${source}_import`;
}

export const IMPORT_RUN_STATUSES = [
  "ready",
  "running",
  "completed",
  "failed",
  "cancelled",
  "expired",
] as const;
export type ImportRunStatus = (typeof IMPORT_RUN_STATUSES)[number];

/** Runs the importer can still review, start or resume. */
export const UNFINISHED_IMPORT_STATUSES: readonly ImportRunStatus[] = ["ready", "running"];

export const IMPORT_DECISIONS = ["create", "merge", "skip"] as const;
export type ImportDecision = (typeof IMPORT_DECISIONS)[number];

export type ImportRowStatus =
  | "pending"
  | "imported"
  | "merged"
  | "already_in_job"
  | "skipped"
  | "failed";

/**
 * Why a staged row cannot be imported as it stands. The first four come from
 * row validation; the rest from comparing the row with the file and with the
 * workspace's candidates.
 */
export const IMPORT_ROW_ISSUES = [
  "firstNameRequired",
  "lastNameRequired",
  "invalidEmailAddress",
  "invalidRow",
  "invalidCustomField",
  "duplicateInFile",
  "candidateInTrash",
  "existsOutsideScope",
] as const;
export type ImportRowIssue = (typeof IMPORT_ROW_ISSUES)[number];

/** Why a confirmed row could not be written. */
export const IMPORT_ROW_ERRORS = [
  "matchUnavailable",
  "candidateBeingDeleted",
  "candidateInTrash",
  "existsOutsideScope",
  "importRowFailed",
] as const;
export type ImportRowError = (typeof IMPORT_ROW_ERRORS)[number];

/** Why a whole run stopped. */
export const IMPORT_FAILURE_CODES = [
  "jobNotFound",
  "jobNotOpen",
  "noOpenPipelineStage",
  "creatorLostAccess",
  "processingFailed",
] as const;
export type ImportFailureCode = (typeof IMPORT_FAILURE_CODES)[number];

export type ImportMatchReason =
  | "email"
  | "phone"
  | "linkedin"
  | "github"
  | "name"
  | "location"
  | "headline";

/** Row filters in the review table. */
export const IMPORT_ROW_FILTERS = [
  "attention",
  "strong",
  "possible",
  "new",
  "problems",
  "all",
] as const;
export type ImportRowFilter = (typeof IMPORT_ROW_FILTERS)[number];

/** Groups a decision can be applied to at once. */
export const IMPORT_DECISION_GROUPS = ["strong", "possible", "new"] as const;
export type ImportDecisionGroup = (typeof IMPORT_DECISION_GROUPS)[number];

export type ImportRunSummary = {
  id: string;
  source: ImportSource;
  /** Null for a Pandapé migration routing rows to their own jobs or the pool. */
  jobId: string | null;
  jobTitle: string;
  fileName: string | null;
  status: ImportRunStatus;
  updateExisting: boolean;
  totalRows: number;
  skippedAtSource: number;
  processedRows: number;
  createdCount: number;
  mergedCount: number;
  alreadyInJobCount: number;
  skippedCount: number;
  failedCount: number;
  failureCode: ImportFailureCode | null;
  createdAt: string;
  /** Pending rows by decision, plus what the analysis found. */
  plan: {
    create: number;
    merge: number;
    skip: number;
    strong: number;
    possible: number;
    problems: number;
    inJob: number;
  };
};

export type ImportReviewRow = {
  id: string;
  rowNumber: number;
  firstName: string;
  lastName: string;
  email: string;
  issue: ImportRowIssue | null;
  match: {
    candidateId: string;
    name: string;
    email: string;
    confidence: "high" | "medium";
    reasons: ImportMatchReason[];
    exactEmail: boolean;
    inJob: boolean;
  } | null;
  decision: ImportDecision;
  allowed: ImportDecision[];
  status: ImportRowStatus;
  errorCode: ImportRowError | null;
};

export type ImportRunView = {
  run: ImportRunSummary;
  filter: ImportRowFilter;
  rows: ImportReviewRow[];
  /** Rows matching the filter; `rows` holds at most one page of them. */
  filterTotal: number;
};

/** The decisions a staged row may take. Skipping is always possible. */
export function allowedImportDecisions(row: {
  issue: string | null;
  matchCandidateId: string | null;
  matchExactEmail: boolean;
}): ImportDecision[] {
  if (row.issue) return ["skip"];
  if (!row.matchCandidateId) return ["create", "skip"];
  // A profile already holds this exact email: a second one cannot be created.
  if (row.matchExactEmail) return ["merge", "skip"];
  return ["merge", "create", "skip"];
}

/**
 * What a row does unless the importer changes it: problems are skipped, a
 * strong match (same email, phone or profile link) is merged into the existing
 * profile, and a name-only match creates a new profile but is flagged for
 * review.
 */
export function defaultImportDecision(row: {
  issue: string | null;
  matchCandidateId: string | null;
  matchConfidence: "high" | "medium" | null;
}): ImportDecision {
  if (row.issue) return "skip";
  if (row.matchCandidateId && row.matchConfidence === "high") return "merge";
  return "create";
}
