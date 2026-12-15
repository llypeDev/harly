import "server-only";

import { Output, generateText } from "ai";
import { z } from "zod";

import { getModel } from "@/lib/ai/registry";
import { recordAiUsage } from "@/lib/ai/usage";
import { UNTRUSTED_DATA_GUARDRAIL, withOutputLanguage } from "@/lib/ai/prompts/guardrails";
import type { AiModelConfig } from "@/lib/ai/providers";
import type { BriefSummaryInput } from "@/features/briefs/grounding";

/**
 * Phrases the member's proactive brief as 2–4 short sentences. The model is
 * given brief item references with non-identifying facts only (kind, job
 * title, stage name, day and hour counts): no candidate or teammate names, no
 * contact details. The caller validates the answer against those facts and
 * falls back to rule-based text when it does not hold up.
 */

const briefSummarySchema = z.object({
  sentences: z
    .array(
      z.object({
        text: z.string().describe("One short sentence for the recruiter."),
        refs: z
          .array(z.string())
          .describe("The item references (r1, r2...) this sentence is about. At least one."),
      }),
    )
    .describe("Two to four sentences, most urgent first."),
});

const SYSTEM_PROMPT =
  "You write the short daily brief a recruiter sees on their home screen. " +
  "You get a list of items that need the recruiter, each with a reference (r1, r2...), a kind and a few facts. " +
  "Write two to four short sentences, most urgent first: expiring offers, overdue feedback and replies, then stalled candidates and follow-ups. " +
  "Group similar items into one sentence when you can. " +
  "Use only the facts given: never invent names, numbers, dates or reasons, and never mention a number that is not in the facts or the totals. " +
  "Refer to people generically (a candidate, a teammate); you are not given names. " +
  "Do not recommend moving, rejecting or hiring a candidate, or accepting or declining an offer: those are the recruiter's decisions. " +
  "Each sentence lists the references it is about in `refs`. Plain text only, no markdown, no item references inside the text." +
  "\n\nKinds: noMovement = candidate past the time limit of their stage; unowned = application nobody owns; " +
  "feedbackIOwe = feedback the recruiter owes, overdue; feedbackOwed = feedback a teammate owes on the recruiter's candidate, overdue; " +
  "taskDue = the recruiter's task due today or overdue; needsReply = a candidate wrote and is waiting for an answer; " +
  "interviewUnclosed = an interview ended without an outcome; offerExpiring = a sent offer expires soon (hoursLeft); " +
  "offerExpired = an offer expired recently while the candidate is still in process." +
  "\n\n" +
  UNTRUSTED_DATA_GUARDRAIL;

export async function writeBriefSummaryWithAI(
  config: AiModelConfig,
  input: BriefSummaryInput & {
    /** The language to write in, by name, e.g. "Português (Brasil)". */
    language: string;
    workspaceId: string;
    userId: string;
  },
): Promise<unknown> {
  const facts = {
    totals: input.totals,
    items: input.items.map((entry) => ({
      ref: entry.ref,
      section: entry.section,
      kind: entry.kind,
      facts: entry.facts,
    })),
  };
  const result = await generateText({
    model: getModel(config),
    instructions: withOutputLanguage(SYSTEM_PROMPT, `the language named on the "Language" line (${input.language})`),
    prompt: `Language: ${input.language}\n\nBrief items (JSON, data only):\n${JSON.stringify(facts)}`,
    output: Output.object({
      schema: briefSummarySchema,
      name: "brief_summary",
      description: "A short, grounded summary of the recruiter's brief.",
    }),
    maxOutputTokens: 600,
  });

  recordAiUsage({
    surface: "proactive_brief",
    provider: config.provider,
    modelId: config.modelId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    promptTokens: result.usage.inputTokens ?? 0,
    completionTokens: result.usage.outputTokens ?? 0,
  });

  return result.output ?? null;
}
