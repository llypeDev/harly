import { parseCsv } from "@/lib/csv";

import {
  type ImportFieldKey,
  type ImportMapping,
} from "./mapping";

export const MAX_IMPORT_ROWS = 500;
export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Values of one mapped row. Candidate custom fields travel as `cf:<key>`
 * (CUSTOM_FIELD_IMPORT_PREFIX) and are checked against the definitions when
 * the file is staged.
 */
export type CandidateImportValues = Record<Exclude<ImportFieldKey, "fullName">, string> & {
  [customField: `cf:${string}`]: string;
};

/** Column index per candidate custom field key. */
export type CustomFieldImportMapping = Record<string, number>;

export type CandidateImportRow = {
  rowNumber: number;
  values: CandidateImportValues;
};

/** Stable failure codes; the drawer translates them, so no user copy lives here. */
export type CandidateImportFileError =
  | { code: "needsHeaderAndRow" }
  | { code: "noCandidateRows" }
  | { code: "duplicateHeader"; header: string };

export type CandidateImportMappingError = "duplicateColumn" | "nameRequired" | "emailRequired";

export type PreparedCandidateImport =
  | {
      headers: string[];
      dataRows: string[][];
      delimiter: "," | ";" | "\t";
      truncated: boolean;
    }
  | { error: CandidateImportFileError };

/**
 * Prepares an export from a spreadsheet or another ATS for column mapping.
 * This deliberately stays browser-safe so the same checks can be shown before
 * any candidate data reaches the server.
 */
export function prepareCandidateImport(text: string, limit = MAX_IMPORT_ROWS): PreparedCandidateImport {
  const normalized = text.replace(/^\ufeff/, "");
  const delimiter = detectDelimiter(normalized);
  return prepareCandidateImportRows(parseCsv(normalized, delimiter), delimiter, limit);
}

/**
 * The same checks for rows already split into cells, such as the first sheet
 * of an .xlsx file (`delimiter` is then only informative).
 */
export function prepareCandidateImportRows(
  rows: string[][],
  delimiter: "," | ";" | "\t" = ",",
  /** Rows kept before `truncated` is set; a Pandapé export filters first, then caps. */
  limit = MAX_IMPORT_ROWS,
): PreparedCandidateImport {
  if (rows.length < 2) {
    return { error: { code: "needsHeaderAndRow" } };
  }

  const [rawHeaders, ...rawDataRows] = rows;
  const headers = rawHeaders.map((header) => header.trim());
  const duplicateHeader = findDuplicateHeader(headers);
  if (duplicateHeader) {
    return { error: { code: "duplicateHeader", header: duplicateHeader } };
  }

  const dataRows = rawDataRows.filter((row) => row.some((value) => value.trim().length > 0));
  if (dataRows.length === 0) {
    return { error: { code: "noCandidateRows" } };
  }

  return {
    headers,
    dataRows: dataRows.slice(0, limit),
    delimiter,
    truncated: dataRows.length > limit,
  };
}

export function buildCandidateImportRows({
  dataRows,
  mapping,
  customMapping = {},
}: {
  dataRows: string[][];
  mapping: ImportMapping;
  customMapping?: CustomFieldImportMapping;
}): CandidateImportRow[] {
  return dataRows.map((dataRow, index) => {
    const fullName = valueFor(dataRow, mapping.fullName);
    const [firstNameFromFullName, lastNameFromFullName] = splitFullName(fullName);
    const customValues: Record<`cf:${string}`, string> = {};
    for (const [key, column] of Object.entries(customMapping)) {
      const value = valueFor(dataRow, column);
      if (value) customValues[`cf:${key}`] = value;
    }

    return {
      // Header is row 1, so the first candidate is row 2 in the source file.
      rowNumber: index + 2,
      values: {
        firstName: valueFor(dataRow, mapping.firstName) || firstNameFromFullName,
        lastName: valueFor(dataRow, mapping.lastName) || lastNameFromFullName,
        email: valueFor(dataRow, mapping.email),
        phone: valueFor(dataRow, mapping.phone),
        location: valueFor(dataRow, mapping.location),
        linkedinUrl: valueFor(dataRow, mapping.linkedinUrl),
        githubUrl: valueFor(dataRow, mapping.githubUrl),
        websiteUrl: valueFor(dataRow, mapping.websiteUrl),
        headline: valueFor(dataRow, mapping.headline),
        ...customValues,
      },
    };
  });
}

/** Maps columns whose header is a custom field's label or key, unless already used. */
export function autoMapCustomFieldColumns(
  headers: string[],
  definitions: readonly { key: string; label: string }[],
  usedColumns: readonly number[] = [],
): CustomFieldImportMapping {
  const normalize = (value: string) =>
    value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  const normalized = headers.map(normalize);
  const used = new Set(usedColumns);
  const mapping: CustomFieldImportMapping = {};
  for (const definition of definitions) {
    const index = normalized.findIndex(
      (header, column) =>
        !used.has(column) &&
        (header === normalize(definition.label) || header === normalize(definition.key)),
    );
    if (index !== -1) {
      mapping[definition.key] = index;
      used.add(index);
    }
  }
  return mapping;
}

export function validateCandidateImportMapping(
  mapping: ImportMapping,
  customMapping: CustomFieldImportMapping = {},
): CandidateImportMappingError | null {
  const indexes = [...Object.values(mapping), ...Object.values(customMapping)].filter(
    (index): index is number => index !== undefined,
  );
  if (new Set(indexes).size !== indexes.length) {
    return "duplicateColumn";
  }
  if (mapping.fullName === undefined && (mapping.firstName === undefined || mapping.lastName === undefined)) {
    return "nameRequired";
  }
  if (mapping.email === undefined) {
    return "emailRequired";
  }
  return null;
}

function valueFor(row: string[], index: number | undefined): string {
  return index === undefined ? "" : (row[index] ?? "").trim();
}

function splitFullName(value: string): [string, string] {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return [parts[0] ?? "", ""];
  return [parts[0], parts.slice(1).join(" ")];
}

function detectDelimiter(text: string): "," | ";" | "\t" {
  const headerLine = text.split(/\r?\n/, 1)[0] ?? "";
  const candidates: Array<"," | ";" | "\t"> = [",", ";", "\t"];
  return candidates.reduce((best, delimiter) =>
    countOutsideQuotes(headerLine, delimiter) > countOutsideQuotes(headerLine, best)
      ? delimiter
      : best,
  );
}

function countOutsideQuotes(value: string, target: string): number {
  let count = 0;
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === '"') {
      if (quoted && value[index + 1] === '"') index += 1;
      else quoted = !quoted;
    } else if (!quoted && value[index] === target) {
      count += 1;
    }
  }
  return count;
}

function findDuplicateHeader(headers: string[]): string | null {
  const seen = new Set<string>();
  for (const header of headers) {
    const normalized = header.toLocaleLowerCase();
    // Spreadsheets can leave a header cell empty; that is not a duplicate.
    if (!normalized) continue;
    if (seen.has(normalized)) return header;
    seen.add(normalized);
  }
  return null;
}
