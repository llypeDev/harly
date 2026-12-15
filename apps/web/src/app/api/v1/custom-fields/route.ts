import { ApiError } from "@harly/api";

import { listCustomFieldDefinitions } from "@/features/custom-fields/data";
import { hasApiScope } from "@/server/api/auth";
import { buildRouteHandler } from "@/server/api/contracts";
import { listCustomFieldsContract } from "@/server/api/contracts/custom-fields";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

/** GET /api/v1/custom-fields: definitions for the entities the key can read. */
export const GET = withApi(
  buildRouteHandler(listCustomFieldsContract, async ({ auth }) => {
    const entities = [
      ...(hasApiScope(auth.scopes, "candidates:read") ? (["candidate"] as const) : []),
      ...(hasApiScope(auth.scopes, "jobs:read") ? (["job"] as const) : []),
    ];
    if (entities.length === 0) {
      throw ApiError.forbidden("This key needs candidates:read or jobs:read.");
    }
    const definitions = await listCustomFieldDefinitions(auth.workspaceId);
    return apiOk(
      definitions
        .filter((definition) => (entities as readonly string[]).includes(definition.entity))
        .map((definition) => ({
          id: definition.id,
          entity: definition.entity,
          key: definition.key,
          label: definition.label,
          type: definition.type,
          options: definition.options,
          required: definition.required,
          helpText: definition.helpText,
          isPublic: definition.isPublic,
          archived: definition.archived,
        })),
    );
  }),
);
