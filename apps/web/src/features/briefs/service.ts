import "server-only";

import { cache } from "react";
import { and, eq, lt } from "drizzle-orm";

import { briefDismissals, db, memberBriefs, user, workspaceSettings } from "@harly/db";

import { getWorkspaceTimeZone } from "@/features/reports/canonical";
import type { WorkspaceSearchActor } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { localeNativeNames, isLocale } from "@/i18n/config";
import { getLocale } from "@/i18n/server";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { isWorkspaceAiEnabled } from "@/lib/ai/availability";
import { createLogger } from "@/lib/logger";
import { writeBriefSummaryWithAI } from "@/lib/ai/surfaces/write-brief";

import { briefSummaryInput, validateBriefSummary } from "./grounding";
import { loadBriefFacts } from "./queries";
import { buildBrief } from "./rules";
import { briefDayKey, resolveBriefTimeZone } from "./schedule";
import type { Brief, BriefSummary } from "./types";

const log = createLogger("briefs");

/** A changed brief writes a new AI summary at most this often; in between the rule-based text is shown. */
const SUMMARY_MIN_INTERVAL_MS = 60 * 60 * 1000;
/** Dismissals older than this are forgotten. */
export const BRIEF_DISMISSAL_RETENTION_DAYS = 60;

/** Whether proactive briefs are on for the workspace (on unless an admin turned them off). */
export async function isProactiveBriefsEnabled(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ enabled: workspaceSettings.proactiveBriefsEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.enabled ?? true;
}

/** The member's time zone: their own, else the workspace's, else UTC. */
export async function briefTimeZoneFor(workspaceId: string, userId: string): Promise<string> {
  const [row] = await db.select({ timezone: user.timezone }).from(user).where(eq(user.id, userId)).limit(1);
  return resolveBriefTimeZone(row?.timezone, await getWorkspaceTimeZone(workspaceId));
}

async function loadDismissals(workspaceId: string, userId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ itemKey: briefDismissals.itemKey, fingerprint: briefDismissals.fingerprint })
    .from(briefDismissals)
    .where(and(eq(briefDismissals.workspaceId, workspaceId), eq(briefDismissals.userId, userId)));
  return new Map(rows.map((row) => [row.itemKey, row.fingerprint]));
}

/** The brief for a member, computed now from workspace data within their permissions and scope. */
export async function buildBriefForActor(
  actor: WorkspaceSearchActor,
  options: { now?: Date; timeZone?: string; includeMessages?: boolean } = {},
): Promise<Brief> {
  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? (await briefTimeZoneFor(actor.workspaceId, actor.userId));
  const dayKey = briefDayKey(now, timeZone);
  const [facts, dismissed] = await Promise.all([
    loadBriefFacts(actor, { now, dayKey, includeMessages: options.includeMessages }),
    loadDismissals(actor.workspaceId, actor.userId),
  ]);
  return buildBrief(facts, dismissed);
}

function parseStoredSummary(text: string | null): BriefSummary | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as BriefSummary;
    return Array.isArray(parsed?.sentences) && parsed.sentences.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The stored AI summary when it was written for this day, these items and this
 * language, and whether a new one may be written now (none was attempted in
 * the last hour).
 */
async function readBriefSummaryState(
  workspaceId: string,
  userId: string,
  brief: Brief,
  locale: string,
): Promise<{ summary: BriefSummary | null; mayGenerate: boolean }> {
  const [row] = await db
    .select({
      summaryText: memberBriefs.summaryText,
      summaryLocale: memberBriefs.summaryLocale,
      summaryDayKey: memberBriefs.summaryDayKey,
      summaryFactsHash: memberBriefs.summaryFactsHash,
      summaryGeneratedAt: memberBriefs.summaryGeneratedAt,
    })
    .from(memberBriefs)
    .where(and(eq(memberBriefs.workspaceId, workspaceId), eq(memberBriefs.userId, userId)))
    .limit(1);
  const recent =
    Boolean(row?.summaryGeneratedAt) && Date.now() - row!.summaryGeneratedAt!.getTime() < SUMMARY_MIN_INTERVAL_MS;
  const matches =
    Boolean(row) &&
    row!.summaryDayKey === brief.dayKey &&
    row!.summaryFactsHash === brief.factsHash &&
    row!.summaryLocale === locale;
  return {
    summary: matches ? parseStoredSummary(row!.summaryText) : null,
    mayGenerate: !matches && !recent,
  };
}

/** The stored AI summary when it was written for this day, these items and this language. */
export async function getCachedBriefSummary(
  workspaceId: string,
  userId: string,
  brief: Brief,
  locale: string,
): Promise<BriefSummary | null> {
  return (await readBriefSummaryState(workspaceId, userId, brief, locale)).summary;
}

/**
 * Write (or reuse) the AI summary of a brief. Returns null when AI is not
 * usable, the brief is empty, a summary was written less than an hour ago for
 * other items, or the answer did not hold up against the facts; the caller
 * then shows the rule-based text.
 */
export async function summarizeBrief(
  actor: WorkspaceSearchActor,
  brief: Brief,
  locale: string,
): Promise<BriefSummary | null> {
  if (brief.totalItems === 0) return null;
  const state = await readBriefSummaryState(actor.workspaceId, actor.userId, brief, locale);
  if (state.summary) return state.summary;
  if (!state.mayGenerate) return null;
  if (!(await isWorkspaceAiEnabled(actor.workspaceId))) return null;

  const config = await getWorkspaceAiConfig(actor.workspaceId);
  if (!config) return null;

  const input = briefSummaryInput(brief);
  const language = isLocale(locale) ? localeNativeNames[locale] : localeNativeNames.en;
  let summary: BriefSummary | null = null;
  try {
    const raw = await writeBriefSummaryWithAI(config, {
      ...input,
      language,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
    });
    summary = validateBriefSummary(raw, input);
  } catch (error) {
    log.warn({ err: error, workspaceId: actor.workspaceId }, "brief summary failed");
  }

  const now = new Date();
  // Recorded even when the answer was dropped, so a failing model is not called on every load.
  await db
    .insert(memberBriefs)
    .values({
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      summaryText: summary ? JSON.stringify(summary) : null,
      summaryLocale: locale,
      summaryDayKey: brief.dayKey,
      summaryFactsHash: brief.factsHash,
      summaryGeneratedAt: now,
    })
    .onConflictDoUpdate({
      target: [memberBriefs.workspaceId, memberBriefs.userId],
      set: {
        summaryText: summary ? JSON.stringify(summary) : null,
        summaryLocale: locale,
        summaryDayKey: brief.dayKey,
        summaryFactsHash: brief.factsHash,
        summaryGeneratedAt: now,
        updatedAt: now,
      },
    });
  return summary;
}

export type MyBrief = {
  brief: Brief;
  /** A stored AI summary for exactly this brief, if one exists. */
  summary: BriefSummary | null;
  /** AI is usable and a summary may be written now, so the page asks for one after it renders. */
  aiAvailable: boolean;
  digestEnabled: boolean;
};

/**
 * The signed-in member's brief (also used by MCP, which runs as the member).
 * Null when an admin turned proactive briefs off.
 */
export const getMyBrief = cache(async (): Promise<MyBrief | null> => {
  const actor = await resolveSearchActor();
  if (!(await isProactiveBriefsEnabled(actor.workspaceId))) return null;
  const locale = await getLocale();
  const brief = await buildBriefForActor(actor);
  const [state, aiEnabled, digestEnabled] = await Promise.all([
    readBriefSummaryState(actor.workspaceId, actor.userId, brief, locale),
    isWorkspaceAiEnabled(actor.workspaceId),
    isBriefDigestEnabled(actor.workspaceId, actor.userId),
  ]);
  return {
    brief,
    summary: state.summary,
    aiAvailable: aiEnabled && state.mayGenerate && brief.totalItems > 0,
    digestEnabled,
  };
});

export async function isBriefDigestEnabled(workspaceId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ enabled: memberBriefs.digestEnabled })
    .from(memberBriefs)
    .where(and(eq(memberBriefs.workspaceId, workspaceId), eq(memberBriefs.userId, userId)))
    .limit(1);
  return row?.enabled ?? false;
}

export async function setBriefDigestEnabled(workspaceId: string, userId: string, enabled: boolean): Promise<void> {
  const now = new Date();
  await db
    .insert(memberBriefs)
    .values({ workspaceId, userId, digestEnabled: enabled })
    .onConflictDoUpdate({
      target: [memberBriefs.workspaceId, memberBriefs.userId],
      set: { digestEnabled: enabled, updatedAt: now },
    });
}

/** Hide an item until its facts change. */
export async function dismissBriefItem(
  workspaceId: string,
  userId: string,
  itemKey: string,
  fingerprint: string,
): Promise<void> {
  await db
    .insert(briefDismissals)
    .values({ workspaceId, userId, itemKey, fingerprint })
    .onConflictDoUpdate({
      target: [briefDismissals.workspaceId, briefDismissals.userId, briefDismissals.itemKey],
      set: { fingerprint, createdAt: new Date() },
    });
}

/** Forget old dismissals; their items are long gone or have changed. */
export async function pruneBriefDismissals(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - BRIEF_DISMISSAL_RETENTION_DAYS * 86_400_000);
  const deleted = await db
    .delete(briefDismissals)
    .where(lt(briefDismissals.createdAt, cutoff))
    .returning({ id: briefDismissals.id });
  return deleted.length;
}

/**
 * The brief of an API key's creator, limited to what the key's scopes cover:
 * a part of the brief is included only when the key holds the scope for the
 * permission that reads it. Candidate conversations are left out (there is no
 * messages scope). Null when an admin turned proactive briefs off.
 */
export async function getBriefForApiKey(
  access: WorkspaceSearchActor,
  scopePermissions: ReadonlySet<string>,
): Promise<{ brief: Brief; summary: BriefSummary | null } | null> {
  if (!(await isProactiveBriefsEnabled(access.workspaceId))) return null;
  const actor: WorkspaceSearchActor = {
    ...access,
    permissions: access.permissions.filter((permission) => scopePermissions.has(permission)),
  };
  const brief = await buildBriefForActor(actor, { includeMessages: false });
  const summary = await getCachedBriefSummary(actor.workspaceId, actor.userId, brief, "en");
  return { brief, summary };
}
