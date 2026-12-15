import "server-only";

import { cache } from "react";
import { and, asc, eq, isNull } from "drizzle-orm";

import { customFieldDefinitions, db, type CustomFieldDefinition } from "@harly/db";

import type { CustomFieldDefinitionView, CustomFieldEntity } from "./shared";

type Database = Pick<typeof db, "select">;

export function toDefinitionView(row: CustomFieldDefinition): CustomFieldDefinitionView {
  return {
    id: row.id,
    entity: row.entity,
    key: row.key,
    label: row.label,
    type: row.type,
    options: Array.isArray(row.options) ? row.options : [],
    required: row.required,
    helpText: row.helpText,
    isPublic: row.entity === "job" && row.isPublic,
    position: row.position,
    archived: row.archivedAt !== null,
  };
}

/**
 * The workspace's custom field definitions, archived ones included (their
 * stored values stay readable). Callers decide what to show: forms use
 * `activeDefinitions`, public surfaces `publicJobCustomFields`.
 */
export async function listCustomFieldDefinitions(
  workspaceId: string,
  options: { entity?: CustomFieldEntity; includeArchived?: boolean; database?: Database } = {},
): Promise<CustomFieldDefinitionView[]> {
  const database = options.database ?? db;
  const rows = await database
    .select()
    .from(customFieldDefinitions)
    .where(
      and(
        eq(customFieldDefinitions.workspaceId, workspaceId),
        options.entity ? eq(customFieldDefinitions.entity, options.entity) : undefined,
        options.includeArchived === false ? isNull(customFieldDefinitions.archivedAt) : undefined,
      ),
    )
    .orderBy(
      asc(customFieldDefinitions.entity),
      asc(customFieldDefinitions.position),
      asc(customFieldDefinitions.createdAt),
    );
  return rows.map(toDefinitionView);
}

/** Request-scoped copy for pages and serializers that read it several times. */
export const getCustomFieldDefinitions = cache(
  (workspaceId: string, entity: CustomFieldEntity) =>
    listCustomFieldDefinitions(workspaceId, { entity }),
);
