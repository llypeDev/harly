"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { ApiError } from "@harly/api";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { createLogger } from "@/lib/logger";

import { createSavedView, deleteSavedView, renameSavedView } from "./service";
import {
  SAVED_VIEW_PERMISSIONS,
  SAVED_VIEW_ROUTES,
  SAVED_VIEW_SURFACES,
  type SavedViewItem,
  type SavedViewSurface,
} from "./shared";

const log = createLogger("saved-views");

type Result<T> = ({ success: true } & T) | { success: false; error: string };

function failure(error: unknown, fallback: string): { success: false; error: string } {
  if (error instanceof Error && !(error instanceof ApiError && error.status >= 500)) {
    return { success: false, error: error.message };
  }
  log.error(error, fallback);
  return { success: false, error: fallback };
}

const surfaceSchema = z.enum(SAVED_VIEW_SURFACES);

/**
 * Every action names the screen it works on and needs that screen's
 * permission. Rename and delete only match views of that screen, so holding
 * `tasks:read` never reaches a candidates view.
 */
async function requireSurface(surface: SavedViewSurface) {
  const { organization: workspace, user } = await requirePermission(
    SAVED_VIEW_PERMISSIONS[surface],
  );
  return { workspaceId: workspace.id, userId: user.id };
}

export async function saveViewAction(input: {
  surface: SavedViewSurface;
  name: string;
  /** The current URL query string; only the surface's filter params are kept. */
  search: string;
}): Promise<Result<{ view: SavedViewItem }>> {
  const parsed = z
    .object({ surface: surfaceSchema, name: z.string().max(200), search: z.string().max(2000) })
    .safeParse(input);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const owner = await requireSurface(parsed.data.surface);
    const view = await createSavedView(owner, parsed.data);
    revalidatePath(SAVED_VIEW_ROUTES[parsed.data.surface]);
    return { success: true, view };
  } catch (error) {
    return failure(error, "Could not save the view.");
  }
}

export async function renameViewAction(input: {
  surface: SavedViewSurface;
  id: string;
  name: string;
}): Promise<Result<{ view: SavedViewItem }>> {
  const parsed = z
    .object({ surface: surfaceSchema, id: z.uuid(), name: z.string().max(200) })
    .safeParse(input);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const owner = await requireSurface(parsed.data.surface);
    const view = await renameSavedView(owner, parsed.data);
    revalidatePath(SAVED_VIEW_ROUTES[parsed.data.surface]);
    return { success: true, view };
  } catch (error) {
    return failure(error, "Could not rename the view.");
  }
}

export async function deleteViewAction(input: {
  surface: SavedViewSurface;
  id: string;
}): Promise<Result<object>> {
  const parsed = z.object({ surface: surfaceSchema, id: z.uuid() }).safeParse(input);
  if (!parsed.success) return { success: false, error: "Invalid request." };
  try {
    const owner = await requireSurface(parsed.data.surface);
    await deleteSavedView(owner, parsed.data);
    revalidatePath(SAVED_VIEW_ROUTES[parsed.data.surface]);
    return { success: true };
  } catch (error) {
    return failure(error, "Could not delete the view.");
  }
}
