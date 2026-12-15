import "server-only";

import { and, eq, isNull, ne, or } from "drizzle-orm";

import { db, member, memberBriefs, organization, user } from "@harly/db";

import { getWorkspaceTimeZone } from "@/features/reports/canonical";
import { getRolePolicy } from "@/features/workspaces/permissions-server";
import { translatorFor } from "@/i18n/translator";
import { isLocale } from "@/i18n/config";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { createLogger } from "@/lib/logger";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

import { briefItemContext, briefItemText, briefSectionTitle } from "./copy";
import { briefDigestDue, resolveBriefTimeZone } from "./schedule";
import {
  buildBriefForActor,
  getCachedBriefSummary,
  isProactiveBriefsEnabled,
  pruneBriefDismissals,
} from "./service";
import type { Brief, BriefSummary } from "./types";

const log = createLogger("brief-digest");

/** At most this many emails are queued per run; the rest go out on the next tick of the window. */
const MAX_SENDS_PER_RUN = 100;
/** Stop starting new members after this long, so the run stays inside its timeout. */
const RUN_BUDGET_MS = 60_000;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * The brief as a simple email body: an optional summary, then each section
 * with its items as links into Harly. Suggestions are not actions in the
 * email; each link opens the screen where the member confirms them.
 */
export function renderBriefDigestHtml(input: {
  brief: Brief;
  summary: BriefSummary | null;
  locale: string;
  origin: string;
  name: string;
}): { subject: string; html: string } {
  const t = translatorFor(input.locale, "features.briefs");
  const firstName = input.name.trim().split(/\s+/)[0] ?? "";
  const subject = t("digest.subject", { count: input.brief.totalItems });
  const parts: string[] = [];
  parts.push(`<p>${escapeHtml(firstName ? t("digest.greeting", { name: firstName }) : t("digest.greetingNoName"))}</p>`);
  if (input.summary) {
    parts.push(`<p>${input.summary.sentences.map((sentence) => escapeHtml(sentence.text)).join(" ")}</p>`);
  } else {
    parts.push(`<p>${escapeHtml(t("digest.intro", { count: input.brief.totalItems }))}</p>`);
  }
  for (const section of input.brief.sections) {
    parts.push(
      `<h3 style="margin:20px 0 6px;font-size:15px;">${escapeHtml(
        briefSectionTitle(t, section.section),
      )} (${section.total})</h3>`,
    );
    parts.push("<ul style=\"margin:0;padding-left:18px;\">");
    for (const entry of section.items) {
      const context = briefItemContext(t, entry);
      parts.push(
        `<li style="margin:4px 0;"><a href="${escapeHtml(`${input.origin}${entry.href}`)}">${escapeHtml(
          briefItemText(t, entry),
        )}</a>${context ? ` <span style="color:#6b6b6b;">· ${escapeHtml(context)}</span>` : ""}</li>`,
      );
    }
    if (section.total > section.items.length) {
      parts.push(
        `<li style="margin:4px 0;"><a href="${escapeHtml(`${input.origin}${section.href}`)}">${escapeHtml(
          t("digest.more", { count: section.total - section.items.length }),
        )}</a></li>`,
      );
    }
    parts.push("</ul>");
  }
  parts.push(
    `<p style="margin-top:20px;"><a href="${escapeHtml(`${input.origin}/dashboard`)}">${escapeHtml(
      t("digest.openHome"),
    )}</a></p>`,
  );
  parts.push(
    `<p style="color:#6b6b6b;font-size:12px;">${escapeHtml(t("digest.footer"))} <a href="${escapeHtml(
      `${input.origin}/account`,
    )}">${escapeHtml(t("digest.manage"))}</a></p>`,
  );
  return { subject, html: parts.join("\n") };
}

/**
 * Send the daily brief email to every member who turned it on, once per local
 * day, in their morning, and only when the brief has something in it. The
 * brief is built as that member, under their current role and scope.
 */
export async function runBriefDigests(now: Date = new Date()): Promise<{
  considered: number;
  sent: number;
  empty: number;
  pruned: number;
}> {
  const started = Date.now();
  const rows = await db
    .select({
      id: memberBriefs.id,
      workspaceId: memberBriefs.workspaceId,
      userId: memberBriefs.userId,
      lastSentOn: memberBriefs.digestLastSentOn,
      email: user.email,
      name: user.name,
      timezone: user.timezone,
      emailLocale: user.preferredEmailLocale,
      role: member.role,
      companyName: organization.name,
    })
    .from(memberBriefs)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, memberBriefs.workspaceId),
        eq(member.userId, memberBriefs.userId),
        eq(member.status, "active"),
      ),
    )
    .innerJoin(user, eq(user.id, memberBriefs.userId))
    .innerJoin(organization, eq(organization.id, memberBriefs.workspaceId))
    .where(eq(memberBriefs.digestEnabled, true));

  const enabledByWorkspace = new Map<string, boolean>();
  const zoneByWorkspace = new Map<string, string>();
  let sent = 0;
  let empty = 0;
  const origin = getHarlyPublicOrigin();

  for (const row of rows) {
    if (sent >= MAX_SENDS_PER_RUN || Date.now() - started > RUN_BUDGET_MS) break;
    try {
      if (!enabledByWorkspace.has(row.workspaceId)) {
        enabledByWorkspace.set(row.workspaceId, await isProactiveBriefsEnabled(row.workspaceId));
      }
      if (!enabledByWorkspace.get(row.workspaceId)) continue;
      if (!zoneByWorkspace.has(row.workspaceId)) {
        zoneByWorkspace.set(row.workspaceId, await getWorkspaceTimeZone(row.workspaceId));
      }
      const timeZone = resolveBriefTimeZone(row.timezone, zoneByWorkspace.get(row.workspaceId));
      const { due, dayKey } = briefDigestDue({ now, timeZone, lastSentOn: row.lastSentOn });
      if (!due) continue;

      // Claim the day first, so two overlapping runs never send twice.
      const [claimed] = await db
        .update(memberBriefs)
        .set({ digestLastSentOn: dayKey, updatedAt: now })
        .where(
          and(
            eq(memberBriefs.id, row.id),
            or(isNull(memberBriefs.digestLastSentOn), ne(memberBriefs.digestLastSentOn, dayKey)),
          ),
        )
        .returning({ id: memberBriefs.id });
      if (!claimed) continue;

      const policy = await getRolePolicy(row.workspaceId, row.role);
      const actor = {
        workspaceId: row.workspaceId,
        userId: row.userId,
        permissions: policy.permissions,
        scope: policy.scope,
      };
      const brief = await buildBriefForActor(actor, { now, timeZone });
      if (brief.totalItems === 0) {
        empty += 1;
        continue;
      }
      const locale = row.emailLocale && isLocale(row.emailLocale) ? row.emailLocale : "en";
      const summary = await getCachedBriefSummary(row.workspaceId, row.userId, brief, locale);
      const { subject, html } = renderBriefDigestHtml({ brief, summary, locale, origin, name: row.name });
      const outboxId = await enqueueEmailOutbox(
        row.workspaceId,
        "brief.digest",
        { to: row.email, subject, bodyHtml: html, companyName: row.companyName },
        `brief-digest:${row.workspaceId}:${row.userId}:${dayKey}`,
      );
      await processEmailOutbox({ ids: [outboxId], workspaceId: row.workspaceId });
      sent += 1;
    } catch (error) {
      log.error({ err: error, workspaceId: row.workspaceId }, "brief digest failed");
    }
  }

  const pruned = await pruneBriefDismissals(now);
  return { considered: rows.length, sent, empty, pruned };
}
