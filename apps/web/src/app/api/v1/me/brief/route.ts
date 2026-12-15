import { API_SCOPE_PERMISSION } from "@/features/developers/api-key-permissions";
import { serializeBrief } from "@/features/briefs/serialize";
import { getBriefForApiKey } from "@/features/briefs/service";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { buildRouteHandler } from "@/server/api/contracts";
import { getMyBriefContract } from "@/server/api/contracts/me";
import { apiOk, withApi } from "@/server/api/respond";

export const runtime = "nodejs";

/** GET /api/v1/me/brief , the proactive brief of the API key's creator. */
export const GET = withApi(
  buildRouteHandler(getMyBriefContract, async ({ auth }) => {
    const scopePermissions = new Set<string>(auth.scopes.map((scope) => API_SCOPE_PERMISSION[scope]));
    const mine = await getBriefForApiKey(auth.access, scopePermissions);
    if (!mine) return apiOk({ enabled: false });
    const origin = getHarlyPublicOrigin().replace(/\/+$/, "");
    return apiOk(serializeBrief(mine, { link: (path) => `${origin}${path}`, surface: "api" }));
  }),
);
