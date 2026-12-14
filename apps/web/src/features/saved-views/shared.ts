import type { Permission } from "@/features/workspaces/permissions";

/**
 * Saved views: a member's named filter set for a dashboard screen. Each screen
 * keeps its filters in the URL, so a view is the query string of that URL.
 * Pure and client-safe.
 */

export const SAVED_VIEW_SURFACES = ["candidates", "pipeline", "reports", "tasks"] as const;
export type SavedViewSurface = (typeof SAVED_VIEW_SURFACES)[number];

export const SAVED_VIEW_ROUTES: Record<SavedViewSurface, string> = {
  candidates: "/dashboard/candidates",
  pipeline: "/dashboard/pipeline",
  reports: "/dashboard/reports",
  tasks: "/dashboard/tasks",
};

/**
 * The permission a member needs to list, save, rename or delete views on a
 * screen: the same permission that screen's page guard asks for.
 */
export const SAVED_VIEW_PERMISSIONS: Record<SavedViewSurface, Permission> = {
  candidates: "candidates:view",
  pipeline: "candidates:view",
  reports: "reports:read",
  tasks: "tasks:read",
};

export const MAX_SAVED_VIEWS_PER_SURFACE = 25;
export const MAX_SAVED_VIEW_NAME_LENGTH = 60;
const MAX_VALUE_LENGTH = 100;

/**
 * Params a view keeps. Anything else (page, the open application or task,
 * import and trash screens, "new" dialogs) describes where the user is, not
 * how the screen is filtered.
 */
const VIEW_PARAMS: Record<SavedViewSurface, readonly string[]> = {
  candidates: ["q", "dept", "role", "stage", "status", "source", "tag", "mine", "stalled", "sort"],
  pipeline: ["job", "jobId", "view", "q", "stage", "status", "hideEmpty", "mine", "stalled"],
  // The period and the sort of the source table.
  reports: ["range", "sources"],
  // A task queue: assignee ("owner", or the older "assignee"), priority,
  // statuses and due state.
  tasks: ["owner", "assignee", "priority", "status", "due"],
};

/** The filter part of a query string for a surface, in a canonical order. */
export function sanitizeViewQuery(surface: SavedViewSurface, search: string): string {
  const source = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const params = new URLSearchParams();
  for (const key of VIEW_PARAMS[surface]) {
    const value = source.get(key)?.trim().slice(0, MAX_VALUE_LENGTH);
    if (value) params.set(key, value);
  }
  return params.toString();
}

export function normalizeViewName(name: string): string {
  return name.trim().replace(/\s+/g, " ").slice(0, MAX_SAVED_VIEW_NAME_LENGTH);
}

export function savedViewHref(surface: SavedViewSurface, query: string): string {
  const route = SAVED_VIEW_ROUTES[surface];
  return query ? `${route}?${query}` : route;
}

export type SavedViewItem = { id: string; name: string; query: string };
