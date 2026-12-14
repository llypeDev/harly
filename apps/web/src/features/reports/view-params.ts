/**
 * Report state kept in the URL, so a link or a saved view reopens the same
 * report:
 *
 *   ?range=30|90|365                 the period (see ./ranges)
 *   ?sources=hires|conversion        how the source table is sorted;
 *                                    applications, the default, is left out
 *
 * Pure and client-safe.
 */

export const SOURCE_SORTS = ["candidates", "hires", "conversion"] as const;
export type SourceSort = (typeof SOURCE_SORTS)[number];
export const DEFAULT_SOURCE_SORT: SourceSort = "candidates";

/** A known sort, or the default for a missing or unknown value. */
export function parseSourceSort(value: string | null | undefined): SourceSort {
  return (SOURCE_SORTS as readonly string[]).includes(value ?? "")
    ? (value as SourceSort)
    : DEFAULT_SOURCE_SORT;
}

/**
 * `search` with one report param written, keeping the others. The default
 * source sort removes its param, so the plain report keeps a plain URL.
 */
export function withReportParam(
  search: string,
  key: "range" | "sources",
  value: string,
): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (key === "sources" && parseSourceSort(value) === DEFAULT_SOURCE_SORT) {
    params.delete("sources");
  } else {
    params.set(key, value);
  }
  return params.toString();
}
