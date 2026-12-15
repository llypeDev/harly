import "server-only";

import { getTranslations } from "@/i18n/server";

import { listCustomFieldDefinitions } from "./data";
import {
  validateCustomFieldValues,
  type CustomFieldDefinitionView,
  type CustomFieldEntity,
  type CustomFieldsError,
  type CustomFieldValues,
} from "./shared";

/** One readable sentence for the first problem, naming the field by label. */
export async function customFieldErrorMessage(
  errors: CustomFieldsError[],
  definitions: CustomFieldDefinitionView[],
): Promise<string> {
  const t = await getTranslations("server.customFields.validation");
  const first = errors[0];
  if (!first) return t("invalidValue", { field: "" });
  const field = definitions.find((definition) => definition.key === first.key)?.label ?? first.key;
  return t(first.code, { field });
}

export type EntityCustomFieldsResult =
  | { ok: true; values: CustomFieldValues; definitions: CustomFieldDefinitionView[] }
  | { ok: false; error: string; errors: CustomFieldsError[] };

/**
 * Loads the entity's definitions and validates a submission against them.
 * Used by dashboard actions, the REST API and MCP tools so every write path
 * applies the same rules.
 */
export async function validateEntityCustomFields(input: {
  workspaceId: string;
  entity: CustomFieldEntity;
  values: Record<string, unknown> | null | undefined;
  existing?: CustomFieldValues | null;
  mode: "merge" | "replace";
  enforceRequired: boolean;
}): Promise<EntityCustomFieldsResult> {
  const definitions = await listCustomFieldDefinitions(input.workspaceId, {
    entity: input.entity,
  });
  const result = validateCustomFieldValues(definitions, input.values, {
    existing: input.existing,
    mode: input.mode,
    enforceRequired: input.enforceRequired,
  });
  if (result.ok) return { ok: true, values: result.values, definitions };
  return {
    ok: false,
    error: await customFieldErrorMessage(result.errors, definitions),
    errors: result.errors,
  };
}
