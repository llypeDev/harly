import { z } from "zod";

import type { ImportRowIssue } from "./import-types";

/**
 * Validation of one imported row. A CSV row and a profile fetched from another
 * ATS arrive as the same `Record<string, string>` (lists and history entries
 * as JSON text), are staged as they are, and are validated with this schema
 * both when previewed and when written, so the preview never promises a row
 * the import would refuse.
 */

const optionalText = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : null;
  });

const importedStringList = z
  .string()
  .optional()
  .transform((value) => {
    try {
      const parsed: unknown = JSON.parse(value ?? "[]");
      return Array.isArray(parsed)
        ? parsed
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean)
            .slice(0, 100)
        : [];
    } catch {
      return [];
    }
  });

export type ImportedEducationEntry = {
  id: string;
  school: string;
  degree: string | null;
  field: string | null;
  startDate: string | null;
  endDate: string | null;
  description: string | null;
};

export type ImportedExperienceEntry = {
  id: string;
  company: string;
  title: string;
  startDate: string | null;
  endDate: string | null;
  current: boolean | null;
  location: string | null;
  description: string | null;
};

const importedEducationEntries = z
  .string()
  .optional()
  .transform((value) => {
    try {
      const parsed: unknown = JSON.parse(value ?? "[]");
      return Array.isArray(parsed)
        ? parsed.filter(
            (entry): entry is ImportedEducationEntry =>
              typeof entry === "object" &&
              entry !== null &&
              typeof (entry as { id?: unknown }).id === "string" &&
              typeof (entry as { school?: unknown }).school === "string",
          )
        : [];
    } catch {
      return [];
    }
  });

const importedExperienceEntries = z
  .string()
  .optional()
  .transform((value) => {
    try {
      const parsed: unknown = JSON.parse(value ?? "[]");
      return Array.isArray(parsed)
        ? parsed.filter(
            (entry): entry is ImportedExperienceEntry =>
              typeof entry === "object" &&
              entry !== null &&
              typeof (entry as { id?: unknown }).id === "string" &&
              typeof (entry as { company?: unknown }).company === "string" &&
              typeof (entry as { title?: unknown }).title === "string",
          )
        : [];
    } catch {
      return [];
    }
  });

const optionalProfileUrl = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim() ?? "";
    if (!trimmed) return null;
    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    return URL.canParse(withProtocol) ? withProtocol : null;
  });

/** A missing value is an empty one, so it gets the field's own message. */
const present = (schema: z.ZodType<string>) =>
  z.preprocess((value) => value ?? "", schema);

export const importRowSchema = z.object({
  firstName: present(z.string().trim().min(1, "firstNameRequired")),
  lastName: present(z.string().trim().min(1, "lastNameRequired")),
  email: present(z.string().trim().email("invalidEmailAddress")).transform((value) =>
    value.toLowerCase(),
  ),
  phone: optionalText,
  location: optionalText,
  linkedinUrl: optionalProfileUrl,
  githubUrl: optionalProfileUrl,
  websiteUrl: optionalProfileUrl,
  headline: optionalText,
  summary: optionalText,
  skills: importedStringList,
  educationEntries: importedEducationEntries,
  experienceEntries: importedExperienceEntries,
});

export type ParsedImportRow = z.output<typeof importRowSchema>;

/** The values a staged row keeps. Anything else in the input is dropped. */
export const IMPORT_ROW_KEYS = [
  "firstName",
  "lastName",
  "email",
  "phone",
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

/** Longest value kept per field; longer text is cut, never rejected. */
const MAX_VALUE_LENGTH = 20_000;

/** Known keys only, every value a string of bounded length. */
export function stagedImportValues(values: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of IMPORT_ROW_KEYS) {
    const value = values[key];
    if (typeof value === "string" && value.length > 0) {
      result[key] = value.slice(0, MAX_VALUE_LENGTH);
    }
  }
  return result;
}

const ROW_ISSUES = new Set<string>(["firstNameRequired", "lastNameRequired", "invalidEmailAddress"]);

export type ImportRowParse =
  | { ok: true; value: ParsedImportRow }
  | { ok: false; issue: ImportRowIssue };

export function parseImportRow(values: Record<string, string> | null | undefined): ImportRowParse {
  const parsed = importRowSchema.safeParse(values ?? {});
  if (parsed.success) return { ok: true, value: parsed.data };
  const message = parsed.error.issues[0]?.message;
  return {
    ok: false,
    issue: message && ROW_ISSUES.has(message) ? (message as ImportRowIssue) : "invalidRow",
  };
}
