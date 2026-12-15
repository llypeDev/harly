"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isDemoMode } from "@harly/config";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getLocale } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";
import { db, workspaceSettings } from "@harly/db";

import {
  buildBriefForActor,
  dismissBriefItem,
  isProactiveBriefsEnabled,
  setBriefDigestEnabled,
  summarizeBrief,
} from "./service";
import { BRIEF_ITEM_KINDS, type BriefSummary } from "./types";

const itemKeySchema = z
  .string()
  .max(120)
  .refine((value) => {
    const [kind, id] = value.split(":");
    return (BRIEF_ITEM_KINDS as readonly string[]).includes(kind ?? "") && z.uuid().safeParse(id).success;
  });

const dismissSchema = z.object({
  itemKey: itemKeySchema,
  fingerprint: z.string().min(1).max(200),
});

type Result = { ok: true } | { ok: false; error: string };

/** Hide one brief item for the signed-in member until its facts change. */
export async function dismissBriefItemAction(input: {
  itemKey: string;
  fingerprint: string;
}): Promise<Result> {
  const parsed = dismissSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const { organization, user } = await getWorkspaceContext();
  await dismissBriefItem(organization.id, user.id, parsed.data.itemKey, parsed.data.fingerprint);
  revalidatePath("/dashboard");
  return { ok: true };
}

/**
 * The AI summary of the member's current brief, written now or reused from
 * today's cache. Null when AI is not usable or the answer was not grounded;
 * Home then keeps the rule-based text.
 */
export async function loadBriefSummaryAction(): Promise<{ summary: BriefSummary | null; factsHash: string | null }> {
  const actor = await resolveSearchActor();
  if (!(await isProactiveBriefsEnabled(actor.workspaceId))) return { summary: null, factsHash: null };
  const brief = await buildBriefForActor(actor);
  const summary = await summarizeBrief(actor, brief, await getLocale());
  return { summary, factsHash: brief.factsHash };
}

/** Turn the signed-in member's daily brief email on or off. */
export async function setBriefDigestAction(enabled: boolean): Promise<Result> {
  if (typeof enabled !== "boolean") return { ok: false, error: "invalid" };
  if (isDemoMode()) return { ok: false, error: "demo" };
  const { organization, user } = await getWorkspaceContext();
  await setBriefDigestEnabled(organization.id, user.id, enabled);
  revalidatePath("/account");
  return { ok: true };
}

/** Workspace switch for proactive briefs (Settings → AI). Requires settings:edit. */
export async function saveProactiveBriefsEnabledAction(enabled: boolean): Promise<Result> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  if (typeof enabled !== "boolean") return { ok: false, error: "invalid" };

  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, proactiveBriefsEnabled: enabled })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { proactiveBriefsEnabled: enabled, updatedAt: new Date() },
    });

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: enabled ? "settings.proactive_briefs_enabled" : "settings.proactive_briefs_disabled",
    severity: "info",
  });

  revalidatePath("/settings/ai");
  revalidatePath("/dashboard");
  return { ok: true };
}
