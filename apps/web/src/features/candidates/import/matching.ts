/**
 * Duplicate analysis for a staged import, pure so it can be unit tested. The
 * database only narrows the field to candidates sharing an identity key with
 * some row (see `importIdentityKeys`); `analyzeImportRows` then applies the
 * same rule as the duplicate banner (`assessDuplicate`) to every row at once.
 */

import {
  assessDuplicate,
  fullNameKey,
  normalizeEmail,
  normalizeGithubUrl,
  normalizeLinkedinUrl,
  phoneKey,
  type DuplicateIdentity,
  type DuplicateReason,
} from "@/features/candidates/duplicate-signals";

import {
  defaultImportDecision,
  type ImportDecision,
  type ImportRowIssue,
} from "./import-types";
import type { ParsedImportRow } from "./rows";

/** A workspace candidate the database returned as a possible match. */
export type ExistingImportCandidate = DuplicateIdentity & {
  id: string;
  email: string;
  /** In the trash: only ever reported, never merged into. */
  deleted: boolean;
  /** Inside the importer's role scope. Others are matched by exact email only. */
  inScope: boolean;
};

export type StagedRowInput = {
  rowNumber: number;
  parsed: ParsedImportRow | null;
  issue: ImportRowIssue | null;
};

export type ImportRowMatch = {
  candidateId: string;
  confidence: "high" | "medium";
  reasons: DuplicateReason[];
  /** The candidate has exactly this email, so creating another is impossible. */
  exactEmail: boolean;
};

export type AnalyzedImportRow = {
  rowNumber: number;
  issue: ImportRowIssue | null;
  match: ImportRowMatch | null;
  decision: ImportDecision;
};

/** Keys the database looks candidates up by, one list per signal. */
export type ImportIdentityKeys = {
  exactEmails: string[];
  emailKeys: string[];
  phoneKeys: string[];
  linkedins: string[];
  githubs: string[];
  nameKeys: string[];
};

export function importIdentityKeys(rows: readonly ParsedImportRow[]): ImportIdentityKeys {
  const sets = {
    exactEmails: new Set<string>(),
    emailKeys: new Set<string>(),
    phoneKeys: new Set<string>(),
    linkedins: new Set<string>(),
    githubs: new Set<string>(),
    nameKeys: new Set<string>(),
  };
  for (const row of rows) {
    sets.exactEmails.add(row.email.toLowerCase());
    const email = normalizeEmail(row.email);
    if (email) sets.emailKeys.add(email);
    const phone = phoneKey(row.phone);
    if (phone) sets.phoneKeys.add(phone);
    const linkedin = normalizeLinkedinUrl(row.linkedinUrl);
    if (linkedin) sets.linkedins.add(linkedin);
    const github = normalizeGithubUrl(row.githubUrl);
    if (github) sets.githubs.add(github);
    const name = fullNameKey(row.firstName, row.lastName);
    if (name) sets.nameKeys.add(name);
  }
  return {
    exactEmails: [...sets.exactEmails],
    emailKeys: [...sets.emailKeys],
    phoneKeys: [...sets.phoneKeys],
    linkedins: [...sets.linkedins],
    githubs: [...sets.githubs],
    nameKeys: [...sets.nameKeys],
  };
}

function push<K>(map: Map<K, ExistingImportCandidate[]>, key: K | null, value: ExistingImportCandidate) {
  if (key === null) return;
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Stronger first: high before medium, then more shared signals. */
function better(a: ImportRowMatch, b: ImportRowMatch): boolean {
  if (a.confidence !== b.confidence) return a.confidence === "high";
  return a.reasons.length > b.reasons.length;
}

/**
 * Per row: its problem, the existing candidate it most likely is, and the
 * default decision.
 *
 * - A row repeating an earlier row's email is a problem (`duplicateInFile`).
 * - A live profile with exactly this email is the match, whatever else
 *   matches: the email index allows only one. Outside the importer's scope it
 *   is a problem (`existsOutsideScope`) and nothing about it is revealed. When
 *   only a trashed profile has the email, the row is a problem
 *   (`candidateInTrash`): recruiter imports never revive the trash.
 * - Otherwise the strongest live, in-scope candidate sharing an email, phone,
 *   profile link or full name.
 */
export function analyzeImportRows(
  rows: readonly StagedRowInput[],
  existing: readonly ExistingImportCandidate[],
): AnalyzedImportRow[] {
  const byExactEmail = new Map<string, ExistingImportCandidate[]>();
  const byEmailKey = new Map<string, ExistingImportCandidate[]>();
  const byPhone = new Map<string, ExistingImportCandidate[]>();
  const byLinkedin = new Map<string, ExistingImportCandidate[]>();
  const byGithub = new Map<string, ExistingImportCandidate[]>();
  const byName = new Map<string, ExistingImportCandidate[]>();
  for (const candidate of existing) {
    push(byExactEmail, candidate.email.trim().toLowerCase(), candidate);
    if (candidate.deleted || !candidate.inScope) continue;
    push(byEmailKey, normalizeEmail(candidate.email), candidate);
    push(byPhone, phoneKey(candidate.phone), candidate);
    push(byLinkedin, normalizeLinkedinUrl(candidate.linkedinUrl), candidate);
    push(byGithub, normalizeGithubUrl(candidate.githubUrl), candidate);
    push(byName, fullNameKey(candidate.firstName, candidate.lastName), candidate);
  }

  const seenEmails = new Set<string>();
  return rows.map((row) => {
    const result = (issue: ImportRowIssue | null, match: ImportRowMatch | null): AnalyzedImportRow => ({
      rowNumber: row.rowNumber,
      issue,
      match,
      decision: defaultImportDecision({
        issue,
        matchCandidateId: match?.candidateId ?? null,
        matchConfidence: match?.confidence ?? null,
      }),
    });

    if (row.issue || !row.parsed) return result(row.issue ?? "invalidRow", null);
    const parsed = row.parsed;

    const emailIdentity = normalizeEmail(parsed.email) ?? parsed.email.toLowerCase();
    if (seenEmails.has(emailIdentity)) return result("duplicateInFile", null);
    seenEmails.add(emailIdentity);

    const exact = byExactEmail.get(parsed.email.toLowerCase()) ?? [];
    const live = exact.find((candidate) => !candidate.deleted);
    if (live) {
      if (!live.inScope) return result("existsOutsideScope", null);
      const assessment = assessDuplicate(parsed, live);
      return result(null, {
        candidateId: live.id,
        confidence: "high",
        reasons: assessment?.reasons ?? ["email"],
        exactEmail: true,
      });
    }
    if (exact.length > 0) return result("candidateInTrash", null);

    const pool = new Map<string, ExistingImportCandidate>();
    for (const list of [
      byEmailKey.get(normalizeEmail(parsed.email) ?? ""),
      byPhone.get(phoneKey(parsed.phone) ?? ""),
      byLinkedin.get(normalizeLinkedinUrl(parsed.linkedinUrl) ?? ""),
      byGithub.get(normalizeGithubUrl(parsed.githubUrl) ?? ""),
      byName.get(fullNameKey(parsed.firstName, parsed.lastName) ?? ""),
    ]) {
      for (const candidate of list ?? []) pool.set(candidate.id, candidate);
    }

    let best: ImportRowMatch | null = null;
    for (const candidate of pool.values()) {
      const assessment = assessDuplicate(parsed, candidate);
      if (!assessment) continue;
      const match: ImportRowMatch = {
        candidateId: candidate.id,
        confidence: assessment.confidence,
        reasons: assessment.reasons,
        exactEmail: false,
      };
      if (!best || better(match, best)) best = match;
    }
    return result(null, best);
  });
}
