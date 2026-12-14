import "server-only";

import { getWorkspaceContext } from "@/features/workspaces/context";
import { can } from "@/features/workspaces/permissions-server";

import { listSavedViewsFor } from "./service";
import { SAVED_VIEW_PERMISSIONS, type SavedViewItem, type SavedViewSurface } from "./shared";

/**
 * The current member's saved views for a surface; empty without the
 * surface's permission (see {@link SAVED_VIEW_PERMISSIONS}).
 */
export async function listMySavedViews(surface: SavedViewSurface): Promise<SavedViewItem[]> {
  if (!(await can(SAVED_VIEW_PERMISSIONS[surface]))) return [];
  const { organization: workspace, user } = await getWorkspaceContext();
  return listSavedViewsFor({ workspaceId: workspace.id, userId: user.id }, surface);
}
