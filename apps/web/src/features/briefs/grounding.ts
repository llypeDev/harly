/**
 * Grounding for the AI-written brief summary. The model only sees short
 * references ("r1", "r2"...) to the brief items with their non-identifying
 * facts, and must name the references each sentence is about. A sentence is
 * kept only when every reference it names exists and every number it states
 * appears in the facts it may use; otherwise it is dropped. When nothing
 * survives, the caller shows the rule-based text instead. Pure and
 * client-safe.
 */

import type { Brief, BriefItem, BriefSummary } from "./types";

export const BRIEF_SUMMARY_MAX_SENTENCES = 4;
export const BRIEF_SUMMARY_MAX_SENTENCE_CHARS = 280;
/** At most this many items are described to the model. */
export const BRIEF_SUMMARY_MAX_ITEMS = 15;

export type BriefSummaryFactItem = {
  ref: string;
  section: BriefItem["section"];
  kind: BriefItem["kind"];
  facts: Record<string, string | number>;
};

export type BriefSummaryInput = {
  items: BriefSummaryFactItem[];
  totals: Record<string, number>;
  /** ref → item key. */
  refs: Map<string, string>;
};

/** The facts the model is given: references, kinds and non-identifying facts only. */
export function briefSummaryInput(brief: Brief): BriefSummaryInput {
  const refs = new Map<string, string>();
  const items: BriefSummaryFactItem[] = [];
  for (const entry of brief.sections.flatMap((section) => section.items).slice(0, BRIEF_SUMMARY_MAX_ITEMS)) {
    const ref = `r${items.length + 1}`;
    refs.set(ref, entry.key);
    items.push({ ref, section: entry.section, kind: entry.kind, facts: entry.facts });
  }
  const totals: Record<string, number> = { all: brief.totalItems };
  for (const section of brief.sections) totals[section.section] = section.total;
  return { items, totals, refs };
}

function numbersIn(value: string): number[] {
  return (value.match(/\d+(?:[.,]\d+)?/g) ?? []).map((match) => Number(match.replace(",", ".")));
}

function cleanSentence(text: string): string {
  return text
    .replace(/[*_`#>|]/g, "")
    .replace(/\[(r\d+)\]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Keep only grounded sentences. Returns null when none is left, so the caller
 * falls back to the rule-based summary.
 */
export function validateBriefSummary(
  raw: unknown,
  input: BriefSummaryInput,
): BriefSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const sentences = (raw as { sentences?: unknown }).sentences;
  if (!Array.isArray(sentences)) return null;

  const factsByRef = new Map(input.items.map((entry) => [entry.ref, entry]));
  const totals = Object.values(input.totals);
  const kept: BriefSummary["sentences"] = [];

  for (const sentence of sentences) {
    if (kept.length >= BRIEF_SUMMARY_MAX_SENTENCES) break;
    if (!sentence || typeof sentence !== "object") continue;
    const text = typeof (sentence as { text?: unknown }).text === "string"
      ? cleanSentence((sentence as { text: string }).text)
      : "";
    if (!text || text.length > BRIEF_SUMMARY_MAX_SENTENCE_CHARS) continue;

    const rawRefs = (sentence as { refs?: unknown }).refs;
    if (!Array.isArray(rawRefs) || rawRefs.length === 0) continue;
    const refs = [...new Set(rawRefs.filter((value): value is string => typeof value === "string"))];
    if (refs.length === 0 || refs.some((ref) => !factsByRef.has(ref))) continue;

    // Every number must come from the facts of the items it names, or a total.
    const allowed = new Set<number>(totals);
    for (const ref of refs) {
      for (const value of Object.values(factsByRef.get(ref)!.facts)) {
        if (typeof value === "number") allowed.add(value);
        else for (const number of numbersIn(value)) allowed.add(number);
      }
    }
    allowed.add(refs.length);
    if (numbersIn(text).some((number) => !allowed.has(number))) continue;

    kept.push({ text, itemKeys: refs.map((ref) => input.refs.get(ref)!) });
  }

  return kept.length > 0 ? { sentences: kept, source: "ai" } : null;
}
