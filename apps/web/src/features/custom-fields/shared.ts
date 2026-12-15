import type {
  CustomFieldOption,
  CustomFieldValue,
  CustomFieldValues,
} from "@harly/db";
import { z } from "zod";

/**
 * Custom fields: the workspace's own fields on candidates and jobs.
 *
 * Pure helpers shared by forms, server actions, the REST API, MCP tools and
 * CSV import. Values are stored keyed by the definition's key, which never
 * changes after creation.
 */

export const CUSTOM_FIELD_ENTITIES = ["candidate", "job"] as const;
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];

export const CUSTOM_FIELD_TYPES = [
  "text",
  "long_text",
  "number",
  "date",
  "select",
  "multi_select",
  "checkbox",
  "url",
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

/** Most active fields per entity, so forms and exports stay usable. */
export const MAX_CUSTOM_FIELDS_PER_ENTITY = 50;
export const MAX_CUSTOM_FIELD_OPTIONS = 50;
export const CUSTOM_FIELD_LABEL_MAX = 80;
export const CUSTOM_FIELD_HELP_MAX = 200;
export const CUSTOM_FIELD_OPTION_LABEL_MAX = 80;
export const CUSTOM_FIELD_TEXT_MAX = 500;
export const CUSTOM_FIELD_LONG_TEXT_MAX = 5000;
export const CUSTOM_FIELD_URL_MAX = 2048;

export type { CustomFieldOption, CustomFieldValue, CustomFieldValues };

/** What forms, serializers and the API need to know about one field. */
export type CustomFieldDefinitionView = {
  id: string;
  entity: CustomFieldEntity;
  key: string;
  label: string;
  type: CustomFieldType;
  options: CustomFieldOption[];
  required: boolean;
  helpText: string | null;
  /** Jobs only: the value may appear on the career page and public API. */
  isPublic: boolean;
  position: number;
  archived: boolean;
};

export const customFieldKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, "invalidKey");

export function isSelectType(type: CustomFieldType): boolean {
  return type === "select" || type === "multi_select";
}

/**
 * A key from a label: lower case, accents folded, other characters turned
 * into underscores. Always starts with a letter and fits customFieldKeySchema.
 */
export function customFieldKeyFromLabel(label: string): string {
  const base = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40)
    .replace(/_+$/g, "");
  if (!base) return "field";
  return /^[a-z]/.test(base) ? base : `field_${base}`.slice(0, 40);
}

export type CustomFieldValueError =
  | "tooLong"
  | "notANumber"
  | "invalidDate"
  | "unknownOption"
  | "notABoolean"
  | "invalidUrl"
  | "invalidValue";

export type NormalizedValue =
  | { ok: true; value: CustomFieldValue | null }
  | { ok: false; error: CustomFieldValueError };

function isBlank(raw: unknown): boolean {
  return (
    raw === null ||
    raw === undefined ||
    (typeof raw === "string" && raw.trim() === "") ||
    (Array.isArray(raw) && raw.length === 0)
  );
}

function optionIdFor(
  options: CustomFieldOption[],
  raw: unknown,
): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const value = String(raw).trim();
  const byId = options.find((option) => option.id === value);
  if (byId) return byId.id;
  const lower = value.toLowerCase();
  return options.find((option) => option.label.toLowerCase() === lower)?.id ?? null;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return (
    date.getUTCFullYear() === Number(match[1]) &&
    date.getUTCMonth() === Number(match[2]) - 1 &&
    date.getUTCDate() === Number(match[3])
  );
}

/**
 * Turns one input value into the stored form for a field, or explains why it
 * can't. Blank input means "no value" (null). Selects accept an option id or
 * its label (case-insensitive); multi-selects also accept a comma-separated
 * string, which is what a CSV cell holds.
 */
export function normalizeCustomFieldValue(
  definition: Pick<CustomFieldDefinitionView, "type" | "options">,
  raw: unknown,
): NormalizedValue {
  if (isBlank(raw)) return { ok: true, value: null };
  switch (definition.type) {
    case "text":
    case "long_text": {
      if (typeof raw !== "string" && typeof raw !== "number") {
        return { ok: false, error: "invalidValue" };
      }
      const value = String(raw).trim();
      const max = definition.type === "text" ? CUSTOM_FIELD_TEXT_MAX : CUSTOM_FIELD_LONG_TEXT_MAX;
      if (value.length > max) return { ok: false, error: "tooLong" };
      return { ok: true, value };
    }
    case "number": {
      const value =
        typeof raw === "number"
          ? raw
          : typeof raw === "string" && /^-?\d+(\.\d+)?$/.test(raw.trim().replace(",", "."))
            ? Number(raw.trim().replace(",", "."))
            : Number.NaN;
      if (!Number.isFinite(value)) return { ok: false, error: "notANumber" };
      return { ok: true, value };
    }
    case "date": {
      if (typeof raw !== "string") return { ok: false, error: "invalidDate" };
      const value = raw.trim().slice(0, 10);
      if (!validDate(value)) return { ok: false, error: "invalidDate" };
      return { ok: true, value };
    }
    case "select": {
      const id = optionIdFor(definition.options, raw);
      return id ? { ok: true, value: id } : { ok: false, error: "unknownOption" };
    }
    case "multi_select": {
      const items = Array.isArray(raw)
        ? raw
        : typeof raw === "string"
          ? raw.split(/[,;]/).map((part) => part.trim()).filter(Boolean)
          : null;
      if (!items) return { ok: false, error: "invalidValue" };
      const ids: string[] = [];
      for (const item of items) {
        const id = optionIdFor(definition.options, item);
        if (!id) return { ok: false, error: "unknownOption" };
        if (!ids.includes(id)) ids.push(id);
      }
      return ids.length ? { ok: true, value: ids } : { ok: true, value: null };
    }
    case "checkbox": {
      if (typeof raw === "boolean") return { ok: true, value: raw };
      const text = String(raw).trim().toLowerCase();
      if (["true", "yes", "y", "1", "sim", "ja", "oui", "si", "sí"].includes(text)) {
        return { ok: true, value: true };
      }
      if (["false", "no", "n", "0", "não", "nao", "nein", "non", "nee"].includes(text)) {
        return { ok: true, value: false };
      }
      return { ok: false, error: "notABoolean" };
    }
    case "url": {
      if (typeof raw !== "string") return { ok: false, error: "invalidUrl" };
      const value = raw.trim();
      if (value.length > CUSTOM_FIELD_URL_MAX) return { ok: false, error: "tooLong" };
      try {
        const url = new URL(value);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          return { ok: false, error: "invalidUrl" };
        }
      } catch {
        return { ok: false, error: "invalidUrl" };
      }
      return { ok: true, value };
    }
  }
}

export type CustomFieldsError = {
  key: string;
  code: CustomFieldValueError | "unknownField" | "archivedField" | "required";
};

export type CustomFieldsResult =
  | { ok: true; values: CustomFieldValues }
  | { ok: false; errors: CustomFieldsError[] };

/**
 * Validates submitted values against the entity's definitions.
 *
 * - `merge` (API PATCH): keys not sent keep their stored value; `null` clears.
 * - `replace` (forms, create): the submission is the full set of editable
 *   fields; values of archived fields are kept untouched.
 *
 * Unknown keys and writes to archived fields are refused. With
 * `enforceRequired`, every active required field must end up with a value.
 */
export function validateCustomFieldValues(
  definitions: CustomFieldDefinitionView[],
  input: Record<string, unknown> | null | undefined,
  options: {
    existing?: CustomFieldValues | null;
    mode: "merge" | "replace";
    enforceRequired: boolean;
  },
): CustomFieldsResult {
  const byKey = new Map(definitions.map((definition) => [definition.key, definition]));
  const existing = sanitizeStoredValues(options.existing);
  const errors: CustomFieldsError[] = [];
  const values: CustomFieldValues = {};

  for (const [key, value] of Object.entries(existing)) {
    const definition = byKey.get(key);
    if (options.mode === "merge" || !definition || definition.archived) {
      values[key] = value;
    }
  }

  for (const [key, raw] of Object.entries(input ?? {})) {
    const definition = byKey.get(key);
    if (!definition) {
      errors.push({ key, code: "unknownField" });
      continue;
    }
    if (definition.archived) {
      // Re-sending the stored value unchanged is harmless (an API client that
      // echoes what it read); anything else is a write to a read-only field.
      if (JSON.stringify(raw ?? null) !== JSON.stringify(existing[key] ?? null)) {
        errors.push({ key, code: "archivedField" });
      }
      continue;
    }
    const normalized = normalizeCustomFieldValue(definition, raw);
    if (!normalized.ok) {
      errors.push({ key, code: normalized.error });
      continue;
    }
    if (normalized.value === null) delete values[key];
    else values[key] = normalized.value;
  }

  if (options.enforceRequired) {
    for (const definition of definitions) {
      if (!definition.required || definition.archived) continue;
      if (errors.some((error) => error.key === definition.key)) continue;
      if (values[definition.key] === undefined) {
        errors.push({ key: definition.key, code: "required" });
      }
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, values };
}

/** Drops anything in a stored jsonb value that is not a plain field value. */
export function sanitizeStoredValues(raw: unknown): CustomFieldValues {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const values: CustomFieldValues = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      values[key] = value;
    } else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      values[key] = value as string[];
    }
  }
  return values;
}

/** Text for one value: option labels for selects, the raw value otherwise. */
export function customFieldValueText(
  definition: Pick<CustomFieldDefinitionView, "type" | "options">,
  value: CustomFieldValue | null | undefined,
  words: { yes: string; no: string } = { yes: "Yes", no: "No" },
): string {
  if (value === null || value === undefined) return "";
  const label = (id: string) =>
    definition.options.find((option) => option.id === id)?.label ?? "";
  switch (definition.type) {
    case "select":
      return typeof value === "string" ? label(value) : "";
    case "multi_select":
      return Array.isArray(value) ? value.map(label).filter(Boolean).join(", ") : "";
    case "checkbox":
      return value === true ? words.yes : value === false ? words.no : "";
    default:
      return Array.isArray(value) ? value.join(", ") : String(value);
  }
}

/** One field as the career page and the public jobs API show it. */
export type PublicCustomField = {
  key: string;
  label: string;
  value: string | number | boolean | string[];
};

/**
 * The only job custom fields allowed to leave through public surfaces: active
 * definitions marked public, with option ids replaced by their labels.
 * Everything else (private or archived fields, candidate fields) is dropped.
 */
export function publicJobCustomFields(
  definitions: CustomFieldDefinitionView[],
  values: unknown,
): PublicCustomField[] {
  const stored = sanitizeStoredValues(values);
  const fields: PublicCustomField[] = [];
  for (const definition of definitions) {
    if (definition.entity !== "job" || !definition.isPublic || definition.archived) continue;
    const value = stored[definition.key];
    if (value === undefined) continue;
    const label = (id: string) =>
      definition.options.find((option) => option.id === id)?.label;
    if (definition.type === "select") {
      const text = typeof value === "string" ? label(value) : undefined;
      if (text) fields.push({ key: definition.key, label: definition.label, value: text });
    } else if (definition.type === "multi_select") {
      const labels = Array.isArray(value)
        ? value.map(label).filter((item): item is string => Boolean(item))
        : [];
      if (labels.length) fields.push({ key: definition.key, label: definition.label, value: labels });
    } else {
      fields.push({ key: definition.key, label: definition.label, value });
    }
  }
  return fields;
}

/**
 * The values an API caller or webhook receives: only keys that still have a
 * definition (archived ones included, they are read-only, not hidden).
 */
export function customFieldsForApi(
  definitions: CustomFieldDefinitionView[],
  values: unknown,
): CustomFieldValues {
  const stored = sanitizeStoredValues(values);
  const keys = new Set(definitions.map((definition) => definition.key));
  return Object.fromEntries(Object.entries(stored).filter(([key]) => keys.has(key)));
}

/** Fields a form shows: active, in their configured order. */
export function activeDefinitions(
  definitions: CustomFieldDefinitionView[],
  entity: CustomFieldEntity,
): CustomFieldDefinitionView[] {
  return definitions
    .filter((definition) => definition.entity === entity && !definition.archived)
    .sort((a, b) => a.position - b.position);
}

/** Request shape every write surface accepts: key → value (null clears). */
export const customFieldsInputSchema = z.record(z.string(), z.unknown());

/**
 * The values CustomFieldInputs mirrors into its hidden input. Undefined when
 * the form has no custom fields, so stored values are left untouched.
 */
export function readCustomFieldsFromForm(
  formData: FormData,
  name = "customFields",
): Record<string, unknown> | undefined {
  const raw = formData.get(name);
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Whether at least one defined field has a value worth showing. */
export function hasCustomFieldValues(
  definitions: CustomFieldDefinitionView[],
  values: unknown,
): boolean {
  const stored = sanitizeStoredValues(values);
  return definitions.some(
    (definition) => customFieldValueText(definition, stored[definition.key]) !== "",
  );
}

/**
 * Fields with a value, for AI tools: key, label, type, the stored value and
 * its readable text (option labels for selects).
 */
export function describeCustomFields(
  definitions: CustomFieldDefinitionView[],
  values: unknown,
): { key: string; label: string; type: CustomFieldType; value: CustomFieldValue; text: string; archived: boolean }[] {
  const stored = sanitizeStoredValues(values);
  return definitions
    .filter((definition) => stored[definition.key] !== undefined)
    .map((definition) => ({
      key: definition.key,
      label: definition.label,
      type: definition.type,
      value: stored[definition.key]!,
      text: customFieldValueText(definition, stored[definition.key], { yes: "yes", no: "no" }),
      archived: definition.archived,
    }));
}
