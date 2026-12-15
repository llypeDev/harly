/**
 * What merging an imported row into an existing candidate changes. Pure, and
 * built on the same resolver as merging two candidates (`merge-fields.ts`), so
 * both follow one rule: a field only one side has takes that value, skills are
 * combined, and where both differ the existing profile wins unless the
 * importer chose to update existing profiles. The email never changes: it is
 * how the candidate is recognised and reached.
 */

import {
  MERGE_FIELDS,
  resolveMergedProfile,
  type MergeFieldChoices,
  type MergeProfile,
} from "@/features/candidates/merge-fields";

import {
  sanitizeStoredValues,
  type CustomFieldValues,
} from "@/features/custom-fields/shared";

import type { ParsedImportRow } from "./rows";

/** Profile columns an import may write on an existing candidate. */
export const IMPORT_MERGE_COLUMNS = [
  "firstName",
  "lastName",
  "phone",
  "address",
  "location",
  "linkedinUrl",
  "githubUrl",
  "websiteUrl",
  "headline",
  "summary",
  "skills",
  "educationEntries",
  "experienceEntries",
] as const;
export type ImportMergeColumn = (typeof IMPORT_MERGE_COLUMNS)[number];

export type ImportMergeChanges = Partial<Record<ImportMergeColumn, unknown>>;

function incomingProfile(row: ParsedImportRow): MergeProfile {
  return {
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    address: row.address,
    location: row.location,
    linkedinUrl: row.linkedinUrl,
    githubUrl: row.githubUrl,
    websiteUrl: row.websiteUrl,
    avatarUrl: null,
    headline: row.headline,
    summary: row.summary,
    timezone: null,
    preferredEmailLocale: null,
    experienceYears: null,
    skills: row.skills,
    educationEntries: row.educationEntries,
    experienceEntries: row.experienceEntries,
  };
}

/**
 * Custom field values after merging an imported row: fields the profile has no
 * value for are filled; with "update existing profiles" the imported values
 * replace the profile's own. Null when nothing changes.
 */
export function importMergeCustomFields(
  existing: unknown,
  incoming: CustomFieldValues,
  updateExisting: boolean,
): CustomFieldValues | null {
  const current = sanitizeStoredValues(existing);
  const next: CustomFieldValues = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (updateExisting || current[key] === undefined) next[key] = value;
  }
  return JSON.stringify(next) === JSON.stringify(current) ? null : next;
}

/** Only the columns whose value actually changes; empty when nothing does. */
export function importMergeChanges(
  existing: MergeProfile,
  row: ParsedImportRow,
  updateExisting: boolean,
): ImportMergeChanges {
  const choices: MergeFieldChoices = {};
  if (updateExisting) {
    for (const key of MERGE_FIELDS) if (key !== "email") choices[key] = "merge";
  }
  const resolved = resolveMergedProfile(existing, incomingProfile(row), choices);
  const changes: ImportMergeChanges = {};
  for (const column of IMPORT_MERGE_COLUMNS) {
    const next = resolved[column];
    if (JSON.stringify(next ?? null) !== JSON.stringify(existing[column] ?? null)) {
      changes[column] = next;
    }
  }
  return changes;
}
