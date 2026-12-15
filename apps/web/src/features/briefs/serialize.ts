/**
 * The brief as plain JSON for the REST API and MCP: English text, absolute
 * links, and suggestions described but never run. Pure.
 */

import { translatorFor } from "@/i18n/translator";

import { briefItemContext, briefItemText, briefSectionTitle } from "./copy";
import type { Brief, BriefAction, BriefSummary } from "./types";

/** The MCP write tool that performs a suggestion, when there is one. */
const MCP_TOOL_FOR: Partial<Record<BriefAction, string>> = {
  createFollowUp: "tasks_create",
  assignToMe: "applications_set_owner",
  extendOffer: "offers_extend_deadline",
};

export type SerializedBrief = {
  enabled: true;
  day: string;
  totalItems: number;
  summary: string | null;
  sections: Array<{
    section: string;
    title: string;
    total: number;
    url: string;
    items: Array<{
      key: string;
      kind: string;
      text: string;
      context: string | null;
      values: Record<string, string | number>;
      url: string;
      suggestion:
        | { action: string; url: string }
        | { action: string; input: Record<string, string | null>; mcpTool?: string | null }
        | null;
    }>;
  }>;
  url: string;
};

export function serializeBrief(
  input: { brief: Brief; summary: BriefSummary | null },
  options: { link: (path: string) => string; surface: "api" | "mcp" },
): SerializedBrief {
  const t = translatorFor("en", "features.briefs");
  return {
    enabled: true,
    day: input.brief.dayKey,
    totalItems: input.brief.totalItems,
    summary: input.summary ? input.summary.sentences.map((sentence) => sentence.text).join(" ") : null,
    sections: input.brief.sections.map((section) => ({
      section: section.section,
      title: briefSectionTitle(t, section.section),
      total: section.total,
      url: options.link(section.href),
      items: section.items.map((entry) => {
        const suggestion = entry.suggestion;
        const values: Record<string, string | number> = {};
        for (const [key, value] of Object.entries(entry.values)) {
          if (typeof value === "string" || typeof value === "number") values[key] = value;
        }
        return {
          key: entry.key,
          kind: entry.kind,
          text: briefItemText(t, entry),
          context: briefItemContext(t, entry) || null,
          values,
          url: options.link(entry.href),
          suggestion: !suggestion
            ? null
            : "href" in suggestion
              ? { action: suggestion.action, url: options.link(suggestion.href) }
              : {
                  action: suggestion.action,
                  input: { ...suggestion.input },
                  ...(options.surface === "mcp" ? { mcpTool: MCP_TOOL_FOR[suggestion.action] ?? null } : {}),
                },
        };
      }),
    })),
    url: options.link("/dashboard"),
  };
}
