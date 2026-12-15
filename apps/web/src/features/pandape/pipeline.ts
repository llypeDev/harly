/**
 * How a Pandapé process's folders become a Harly pipeline. Pure; kept apart
 * from shared.ts so client components don't pull the stage defaults in.
 */
import { DEFAULT_PIPELINE_STAGES, type StageKind } from "@harly/db/stage-kind";

import {
  isTerminalPandapeKind,
  normalizeFolderName,
  suggestPandapeStageKind,
  type PandapeFolder,
  type PandapeStageKind,
} from "./shared";

export type PlannedStage = { name: string; kind: StageKind; color: string };

const KIND_COLOR: Record<string, string> = Object.fromEntries(
  DEFAULT_PIPELINE_STAGES.map((stage) => [stage.kind, stage.color]),
);
const CUSTOM_COLOR = "#F1F5F9";

function defaultStage(kind: "applied" | "hired" | "rejected"): PlannedStage {
  const stage = DEFAULT_PIPELINE_STAGES.find((entry) => entry.kind === kind)!;
  return { name: stage.name, kind, color: stage.color };
}

/**
 * Turns a Pandapé process's folders into a Harly pipeline: folders in their
 * Pandapé order with the confirmed kinds, hired and rejected folders moved to
 * the end, duplicate names made unique, and the stages every Harly job needs
 * (somewhere to land, a hired and a rejected stage) added when missing.
 */
export function planPipeline(
  folders: readonly PandapeFolder[],
  kinds: Readonly<Record<string, PandapeStageKind>>,
): PlannedStage[] {
  const ordered = [...folders]
    .map((folder) => ({ ...folder, name: normalizeFolderName(folder.name) }))
    .filter((folder) => folder.name.length > 0)
    .sort((a, b) => a.sort - b.sort);
  const open: PlannedStage[] = [];
  const terminal: PlannedStage[] = [];
  const used = new Set<string>();
  for (const folder of ordered) {
    const kind = kinds[folder.name] ?? suggestPandapeStageKind(folder.name);
    let name = folder.name.slice(0, 100);
    for (let suffix = 2; used.has(name.toLowerCase()); suffix += 1) {
      name = `${folder.name.slice(0, 95)} (${suffix})`;
    }
    used.add(name.toLowerCase());
    const stage = { name, kind, color: KIND_COLOR[kind] ?? CUSTOM_COLOR };
    (isTerminalPandapeKind(kind) ? terminal : open).push(stage);
  }
  const withDefault = (list: PlannedStage[], kind: "applied" | "hired" | "rejected") => {
    const fallback = defaultStage(kind);
    if (used.has(fallback.name.toLowerCase())) fallback.name = `${fallback.name} (Harly)`;
    used.add(fallback.name.toLowerCase());
    return [...list, fallback];
  };
  let pipeline = open.length > 0 ? open : withDefault([], "applied");
  let ends = terminal;
  if (!ends.some((stage) => stage.kind === "hired")) ends = withDefault(ends, "hired");
  if (!ends.some((stage) => stage.kind === "rejected")) ends = withDefault(ends, "rejected");
  pipeline = [...pipeline, ...ends];
  return pipeline;
}
