"use server";

import { revalidatePath } from "next/cache";
import { and, eq, isNull, max, sql } from "drizzle-orm";
import { z } from "zod";

import { customFieldDefinitions, db } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";
import { randomId } from "@/lib/utils";

import { listCustomFieldDefinitions } from "./data";
import {
  CUSTOM_FIELD_ENTITIES,
  CUSTOM_FIELD_HELP_MAX,
  CUSTOM_FIELD_LABEL_MAX,
  CUSTOM_FIELD_OPTION_LABEL_MAX,
  CUSTOM_FIELD_TYPES,
  MAX_CUSTOM_FIELD_OPTIONS,
  MAX_CUSTOM_FIELDS_PER_ENTITY,
  customFieldKeyFromLabel,
  customFieldKeySchema,
  isSelectType,
  type CustomFieldDefinitionView,
  type CustomFieldEntity,
  type CustomFieldOption,
} from "./shared";

export type CustomFieldActionResult = { ok: boolean; error?: string };

const SETTINGS_PATH = "/settings/hiring";

/**
 * Active definitions for a candidate or job form. Reading them needs only the
 * matching view permission: labels and options are not sensitive, and the
 * write itself checks the edit permission.
 */
export async function getCustomFieldFormDefinitionsAction(
  entity: CustomFieldEntity,
): Promise<CustomFieldDefinitionView[]> {
  if (!CUSTOM_FIELD_ENTITIES.includes(entity)) return [];
  const context = await requirePermission(entity === "job" ? "jobs:view" : "candidates:view");
  return listCustomFieldDefinitions(context.organization.id, {
    entity,
    includeArchived: false,
  });
}

const optionsSchema = z
  .array(
    z.object({
      id: z.string().trim().max(64).optional(),
      label: z.string().trim().min(1).max(CUSTOM_FIELD_OPTION_LABEL_MAX),
    }),
  )
  .max(MAX_CUSTOM_FIELD_OPTIONS);

const fieldInputSchema = z.object({
  label: z.string().trim().min(1).max(CUSTOM_FIELD_LABEL_MAX),
  helpText: z.string().trim().max(CUSTOM_FIELD_HELP_MAX).optional().nullable(),
  options: optionsSchema.optional(),
  required: z.boolean().optional(),
  isPublic: z.boolean().optional(),
});

const createSchema = fieldInputSchema.extend({
  entity: z.enum(CUSTOM_FIELD_ENTITIES),
  type: z.enum(CUSTOM_FIELD_TYPES),
  key: z.string().trim().optional(),
});

export type CustomFieldInput = z.input<typeof fieldInputSchema>;
export type CreateCustomFieldInput = z.input<typeof createSchema>;

/**
 * Options keep their ids so stored values survive a rename; new options get
 * a fresh id. Labels must be unique (case-insensitive) within the field.
 */
function resolveOptions(
  input: { id?: string; label: string }[] | undefined,
  existing: CustomFieldOption[],
): CustomFieldOption[] | "duplicateOption" {
  const known = new Set(existing.map((option) => option.id));
  const seen = new Set<string>();
  const options: CustomFieldOption[] = [];
  for (const option of input ?? []) {
    const lower = option.label.toLowerCase();
    if (seen.has(lower)) return "duplicateOption";
    seen.add(lower);
    options.push({
      id: option.id && known.has(option.id) ? option.id : `opt_${randomId().slice(0, 12)}`,
      label: option.label,
    });
  }
  return options;
}

export async function createCustomFieldAction(
  input: CreateCustomFieldInput,
): Promise<CustomFieldActionResult & { key?: string }> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.customFields.actions");
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidField") };
  const data = parsed.data;
  const workspaceId = context.organization.id;

  const key = data.key ? data.key : customFieldKeyFromLabel(data.label);
  if (!customFieldKeySchema.safeParse(key).success) return { ok: false, error: t("invalidKey") };

  const options = isSelectType(data.type) ? resolveOptions(data.options, []) : [];
  if (options === "duplicateOption") return { ok: false, error: t("duplicateOption") };
  if (isSelectType(data.type) && options.length === 0) {
    return { ok: false, error: t("optionsRequired") };
  }

  const existing = await listCustomFieldDefinitions(workspaceId, { entity: data.entity });
  if (existing.some((definition) => definition.key === key)) {
    return { ok: false, error: t("keyTaken") };
  }
  if (existing.some((definition) => definition.label.toLowerCase() === data.label.toLowerCase())) {
    return { ok: false, error: t("labelTaken") };
  }
  if (existing.filter((definition) => !definition.archived).length >= MAX_CUSTOM_FIELDS_PER_ENTITY) {
    return { ok: false, error: t("tooManyFields", { max: MAX_CUSTOM_FIELDS_PER_ENTITY }) };
  }

  const [{ last } = { last: null }] = await db
    .select({ last: max(customFieldDefinitions.position) })
    .from(customFieldDefinitions)
    .where(
      and(
        eq(customFieldDefinitions.workspaceId, workspaceId),
        eq(customFieldDefinitions.entity, data.entity),
      ),
    );

  try {
    await db.insert(customFieldDefinitions).values({
      workspaceId,
      entity: data.entity,
      key,
      label: data.label,
      type: data.type,
      options,
      required: data.required ?? false,
      helpText: data.helpText || null,
      isPublic: data.entity === "job" ? (data.isPublic ?? false) : false,
      position: (last ?? -1) + 1,
      createdById: context.user.id,
    });
  } catch {
    // The unique index caught a concurrent create with the same key.
    return { ok: false, error: t("keyTaken") };
  }

  await logAuditEvent({
    workspaceId,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "settings.custom_field_created",
    resourceType: "custom_field",
    resourceId: `${data.entity}:${key}`,
    metadata: { entity: data.entity, key, type: data.type, label: data.label },
  });
  revalidatePath(SETTINGS_PATH);
  return { ok: true, key };
}

const idSchema = z.string().uuid();

export async function updateCustomFieldAction(
  id: string,
  input: CustomFieldInput,
): Promise<CustomFieldActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.customFields.actions");
  const parsedId = idSchema.safeParse(id);
  const parsed = fieldInputSchema.safeParse(input);
  if (!parsedId.success) return { ok: false, error: t("unknownField") };
  if (!parsed.success) return { ok: false, error: t("invalidField") };
  const workspaceId = context.organization.id;

  const [current] = await db
    .select()
    .from(customFieldDefinitions)
    .where(
      and(
        eq(customFieldDefinitions.workspaceId, workspaceId),
        eq(customFieldDefinitions.id, parsedId.data),
      ),
    )
    .limit(1);
  if (!current) return { ok: false, error: t("unknownField") };

  const [labelClash] = await db
    .select({ id: customFieldDefinitions.id })
    .from(customFieldDefinitions)
    .where(
      and(
        eq(customFieldDefinitions.workspaceId, workspaceId),
        eq(customFieldDefinitions.entity, current.entity),
        sql`lower(${customFieldDefinitions.label}) = lower(${parsed.data.label})`,
        sql`${customFieldDefinitions.id} <> ${current.id}`,
      ),
    )
    .limit(1);
  if (labelClash) return { ok: false, error: t("labelTaken") };

  let options = current.options;
  if (isSelectType(current.type) && parsed.data.options) {
    const resolved = resolveOptions(parsed.data.options, current.options);
    if (resolved === "duplicateOption") return { ok: false, error: t("duplicateOption") };
    if (resolved.length === 0) return { ok: false, error: t("optionsRequired") };
    options = resolved;
  }

  // Type, key and entity never change: stored values and integrations rely on them.
  await db
    .update(customFieldDefinitions)
    .set({
      label: parsed.data.label,
      helpText: parsed.data.helpText || null,
      options,
      required: parsed.data.required ?? current.required,
      isPublic: current.entity === "job" ? (parsed.data.isPublic ?? current.isPublic) : false,
      updatedAt: new Date(),
    })
    .where(eq(customFieldDefinitions.id, current.id));

  await logAuditEvent({
    workspaceId,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "settings.custom_field_updated",
    resourceType: "custom_field",
    resourceId: `${current.entity}:${current.key}`,
    metadata: {
      entity: current.entity,
      key: current.key,
      label: parsed.data.label,
      required: parsed.data.required ?? current.required,
      isPublic: current.entity === "job" ? (parsed.data.isPublic ?? current.isPublic) : false,
    },
  });
  revalidatePath(SETTINGS_PATH);
  return { ok: true };
}

export async function setCustomFieldArchivedAction(
  id: string,
  archived: boolean,
): Promise<CustomFieldActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.customFields.actions");
  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success) return { ok: false, error: t("unknownField") };
  const workspaceId = context.organization.id;

  if (!archived) {
    const [field] = await db
      .select({ entity: customFieldDefinitions.entity })
      .from(customFieldDefinitions)
      .where(
        and(
          eq(customFieldDefinitions.workspaceId, workspaceId),
          eq(customFieldDefinitions.id, parsedId.data),
        ),
      )
      .limit(1);
    if (!field) return { ok: false, error: t("unknownField") };
    const active = await db
      .select({ id: customFieldDefinitions.id })
      .from(customFieldDefinitions)
      .where(
        and(
          eq(customFieldDefinitions.workspaceId, workspaceId),
          eq(customFieldDefinitions.entity, field.entity),
          isNull(customFieldDefinitions.archivedAt),
        ),
      );
    if (active.length >= MAX_CUSTOM_FIELDS_PER_ENTITY) {
      return { ok: false, error: t("tooManyFields", { max: MAX_CUSTOM_FIELDS_PER_ENTITY }) };
    }
  }

  const [updated] = await db
    .update(customFieldDefinitions)
    .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
    .where(
      and(
        eq(customFieldDefinitions.workspaceId, workspaceId),
        eq(customFieldDefinitions.id, parsedId.data),
      ),
    )
    .returning({ entity: customFieldDefinitions.entity, key: customFieldDefinitions.key });
  if (!updated) return { ok: false, error: t("unknownField") };

  await logAuditEvent({
    workspaceId,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: archived ? "settings.custom_field_archived" : "settings.custom_field_restored",
    resourceType: "custom_field",
    resourceId: `${updated.entity}:${updated.key}`,
    metadata: { entity: updated.entity, key: updated.key },
  });
  revalidatePath(SETTINGS_PATH);
  return { ok: true };
}

export async function reorderCustomFieldsAction(
  entity: CustomFieldEntity,
  orderedIds: string[],
): Promise<CustomFieldActionResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.customFields.actions");
  const parsed = z
    .object({ entity: z.enum(CUSTOM_FIELD_ENTITIES), ids: z.array(idSchema).max(500) })
    .safeParse({ entity, ids: orderedIds });
  if (!parsed.success) return { ok: false, error: t("invalidField") };
  const workspaceId = context.organization.id;

  const current = await listCustomFieldDefinitions(workspaceId, { entity: parsed.data.entity });
  const known = new Set(current.map((definition) => definition.id));
  if (
    parsed.data.ids.length !== current.length ||
    parsed.data.ids.some((fieldId) => !known.has(fieldId))
  ) {
    return { ok: false, error: t("staleOrder") };
  }

  await db.transaction(async (tx) => {
    for (const [position, fieldId] of parsed.data.ids.entries()) {
      await tx
        .update(customFieldDefinitions)
        .set({ position, updatedAt: new Date() })
        .where(
          and(
            eq(customFieldDefinitions.workspaceId, workspaceId),
            eq(customFieldDefinitions.id, fieldId),
          ),
        );
    }
  });

  await logAuditEvent({
    workspaceId,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "settings.custom_field_reordered",
    resourceType: "custom_field",
    resourceId: parsed.data.entity,
    metadata: { entity: parsed.data.entity },
  });
  revalidatePath(SETTINGS_PATH);
  return { ok: true };
}
