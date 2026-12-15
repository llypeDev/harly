/**
 * Pure rules that turn the member's workspace facts into a brief. No database,
 * no AI: the same facts always give the same brief, so it works without an AI
 * provider and is easy to test. The queries that load the facts apply the
 * member's permissions and role scope (queries.ts); this file decides what to
 * show, in which order, and which single action to suggest for each item.
 *
 * Suggestions are limited to follow-ups, owner assignment, feedback reminders,
 * deadline extensions and links. A hiring decision (move, reject, hire, offer
 * decision) is never proposed.
 */

import {
  BRIEF_SECTION_OF,
  BRIEF_SECTIONS,
  type Brief,
  type BriefItem,
  type BriefSection,
  type BriefSectionView,
  type BriefSuggestion,
} from "./types";

/** At most this many items per section are shown; the totals count all of them. */
export const BRIEF_ITEMS_PER_SECTION = 5;
/** An overdue feedback request is reminded at most this often and this many times (same as the scheduler). */
export const BRIEF_REMIND_EVERY_HOURS = 24;
export const BRIEF_MAX_REMINDERS = 3;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export type BriefPermissions = {
  /** tasks:write */
  createTasks: boolean;
  /** candidates:edit */
  editCandidates: boolean;
  /** collab:write */
  collabWrite: boolean;
  /** offers:manage */
  manageOffers: boolean;
};

type Listed<T> = { total: number; items: T[] } | null;

export type BriefFacts = {
  now: Date;
  dayKey: string;
  userId: string;
  can: BriefPermissions;
  noMovement: Listed<{
    applicationId: string;
    candidateId: string;
    name: string;
    job: string;
    stage: string;
    stageId: string;
    stageEnteredAt: string;
    daysInStage: number;
    slaDays: number;
  }>;
  unowned: Listed<{
    applicationId: string;
    candidateId: string;
    name: string;
    job: string;
    stage: string;
    createdAt: string;
  }>;
  feedbackIOwe: Listed<{
    requestId: string;
    interviewId: string | null;
    applicationId: string;
    candidateId: string;
    name: string;
    job: string;
    dueAt: string;
  }>;
  feedbackOwed: Listed<{
    requestId: string;
    interviewId: string | null;
    applicationId: string;
    candidateId: string;
    name: string;
    job: string;
    reviewerName: string;
    dueAt: string;
    remindedAt: string | null;
    reminderCount: number;
    /** When the request was last asked or refreshed (ad-hoc requests reset on a re-ask). */
    updatedAt: string;
  }>;
  tasks: Listed<{
    taskId: string;
    title: string;
    dueDate: string;
    candidateName: string | null;
    job: string | null;
  }>;
  needsReply: Listed<{
    threadId: string;
    subject: string;
    candidateName: string | null;
    lastInboundAt: string;
    lastInboundMessageId: string;
  }>;
  unclosedInterviews: Listed<{
    interviewId: string;
    candidateId: string;
    applicationId: string;
    name: string;
    job: string;
    label: string;
    endedAt: string;
  }>;
  offersExpiring: Listed<{
    offerId: string;
    applicationId: string;
    candidateId: string;
    name: string;
    job: string;
    title: string;
    expiresAt: string;
  }>;
  offersExpired: Listed<{
    offerId: string;
    applicationId: string;
    candidateId: string;
    name: string;
    job: string;
    title: string;
    expiresAt: string;
  }>;
};

function daysBetween(fromIso: string, now: Date): number {
  const from = new Date(fromIso).getTime();
  if (Number.isNaN(from)) return 0;
  return Math.max(0, Math.floor((now.getTime() - from) / DAY_MS));
}

function candidateHref(candidateId: string, applicationId?: string): string {
  return applicationId
    ? `/dashboard/candidates/${candidateId}?application=${applicationId}`
    : `/dashboard/candidates/${candidateId}`;
}

/**
 * Whether an overdue feedback request may be reminded now: the same throttle
 * and cap as the scheduler's nudges. An interview request is reminded at most
 * once a day and three times; a request a teammate made from the profile is
 * asked again (which sets a new deadline) at most once a day.
 */
export function canRemindFeedback(
  request: {
    interviewId: string | null;
    remindedAt: string | null;
    reminderCount: number;
    updatedAt: string;
  },
  now: Date,
): boolean {
  const cutoff = now.getTime() - BRIEF_REMIND_EVERY_HOURS * HOUR_MS;
  if (request.interviewId) {
    if (request.reminderCount >= BRIEF_MAX_REMINDERS) return false;
    return !request.remindedAt || new Date(request.remindedAt).getTime() <= cutoff;
  }
  const lastAsked = new Date(request.updatedAt).getTime();
  const lastReminded = request.remindedAt ? new Date(request.remindedAt).getTime() : 0;
  return Math.max(lastAsked, lastReminded) <= cutoff;
}

function item(
  input: Omit<BriefItem, "section">,
): BriefItem {
  return { ...input, section: BRIEF_SECTION_OF[input.kind] };
}

/** Every candidate item the facts produce, before dismissals and trimming. */
export function briefItemsFromFacts(facts: BriefFacts): BriefItem[] {
  const { now, can } = facts;
  const items: BriefItem[] = [];

  for (const row of facts.noMovement?.items ?? []) {
    const overBy = Math.max(0, row.daysInStage - row.slaDays);
    items.push(
      item({
        key: `noMovement:${row.applicationId}`,
        kind: "noMovement",
        fingerprint: `${row.stageId}|${row.stageEnteredAt}`,
        priority: 50 + Math.min(overBy, 30),
        href: candidateHref(row.candidateId, row.applicationId),
        values: { candidate: row.name, job: row.job, stage: row.stage, days: row.daysInStage, slaDays: row.slaDays },
        facts: { job: row.job, stage: row.stage, daysInStage: row.daysInStage, slaDays: row.slaDays },
        suggestion: can.createTasks
          ? {
              action: "createFollowUp",
              tool: "createTask",
              input: { candidateId: row.candidateId, applicationId: row.applicationId, jobId: null },
            }
          : null,
      }),
    );
  }

  for (const row of facts.unowned?.items ?? []) {
    const days = daysBetween(row.createdAt, now);
    items.push(
      item({
        key: `unowned:${row.applicationId}`,
        kind: "unowned",
        fingerprint: "unowned",
        priority: 40 + Math.min(days, 30),
        href: candidateHref(row.candidateId, row.applicationId),
        values: { candidate: row.name, job: row.job, stage: row.stage, days },
        facts: { job: row.job, stage: row.stage, daysWaiting: days },
        suggestion: can.editCandidates
          ? {
              action: "assignToMe",
              tool: "assignApplicationOwner",
              input: { applicationId: row.applicationId, ownerId: facts.userId },
            }
          : null,
      }),
    );
  }

  for (const row of facts.feedbackIOwe?.items ?? []) {
    const days = daysBetween(row.dueAt, now);
    items.push(
      item({
        key: `feedbackIOwe:${row.requestId}`,
        kind: "feedbackIOwe",
        fingerprint: row.dueAt,
        priority: 70 + Math.min(days, 30),
        href: candidateHref(row.candidateId, row.applicationId),
        values: { candidate: row.name, job: row.job, days, dueAt: row.dueAt },
        facts: { job: row.job, daysOverdue: days },
        suggestion: { action: "writeFeedback", href: candidateHref(row.candidateId, row.applicationId) },
      }),
    );
  }

  for (const row of facts.feedbackOwed?.items ?? []) {
    const days = daysBetween(row.dueAt, now);
    const remindable = can.collabWrite && canRemindFeedback(row, now);
    items.push(
      item({
        key: `feedbackOwed:${row.requestId}`,
        kind: "feedbackOwed",
        // A reminder or a new deadline changes the facts, so a dismissed item returns then.
        fingerprint: `${row.dueAt}|${row.reminderCount}`,
        priority: 55 + Math.min(days, 30),
        href: candidateHref(row.candidateId, row.applicationId),
        values: { candidate: row.name, job: row.job, teammate: row.reviewerName, days, dueAt: row.dueAt },
        facts: { job: row.job, daysOverdue: days, remindersSent: row.reminderCount },
        suggestion: remindable
          ? {
              action: "remindFeedback",
              tool: "remindFeedback",
              input: { requestId: row.requestId, applicationId: row.applicationId },
            }
          : null,
      }),
    );
  }

  for (const row of facts.tasks?.items ?? []) {
    const due = row.dueDate.slice(0, 10) < facts.dayKey ? "overdue" : "today";
    const days = due === "overdue" ? daysBetween(row.dueDate, now) : 0;
    items.push(
      item({
        key: `taskDue:${row.taskId}`,
        kind: "taskDue",
        fingerprint: row.dueDate.slice(0, 10),
        priority: due === "overdue" ? 65 + Math.min(days, 30) : 45,
        href: "/dashboard/tasks?owner=me&due=overdue,today",
        values: {
          task: row.title,
          candidate: row.candidateName ?? undefined,
          job: row.job ?? undefined,
          due,
          days,
          dueAt: row.dueDate,
        },
        facts: { due, daysOverdue: days, ...(row.job ? { job: row.job } : {}) },
        suggestion: { action: "openTask", href: "/dashboard/tasks?owner=me&due=overdue,today" },
      }),
    );
  }

  for (const row of facts.needsReply?.items ?? []) {
    const days = daysBetween(row.lastInboundAt, now);
    const href = `/dashboard/inbox?filter=needs-reply&thread=${row.threadId}`;
    items.push(
      item({
        key: `needsReply:${row.threadId}`,
        kind: "needsReply",
        fingerprint: row.lastInboundMessageId,
        priority: 60 + Math.min(days, 30),
        href,
        values: { candidate: row.candidateName ?? undefined, subject: row.subject, days },
        facts: { daysWaiting: days },
        suggestion: { action: "openReply", href },
      }),
    );
  }

  for (const row of facts.unclosedInterviews?.items ?? []) {
    const days = daysBetween(row.endedAt, now);
    const href = candidateHref(row.candidateId, row.applicationId);
    items.push(
      item({
        key: `interviewUnclosed:${row.interviewId}`,
        kind: "interviewUnclosed",
        fingerprint: row.endedAt,
        priority: 50 + Math.min(days, 14),
        href,
        values: { candidate: row.name, job: row.job, interview: row.label, days },
        facts: { job: row.job, daysSinceInterview: days },
        suggestion: { action: "recordOutcome", href },
      }),
    );
  }

  for (const row of facts.offersExpiring?.items ?? []) {
    const hoursLeft = Math.max(0, Math.round((new Date(row.expiresAt).getTime() - now.getTime()) / HOUR_MS));
    items.push(
      item({
        key: `offerExpiring:${row.offerId}`,
        kind: "offerExpiring",
        fingerprint: row.expiresAt,
        priority: 90 + Math.max(0, 48 - hoursLeft) / 4,
        href: candidateHref(row.candidateId, row.applicationId),
        values: { candidate: row.name, job: row.job, offer: row.title, hoursLeft, dueAt: row.expiresAt },
        facts: { job: row.job, hoursLeft },
        suggestion: can.manageOffers
          ? {
              action: "extendOffer",
              tool: "extendOfferDeadline",
              input: { offerId: row.offerId, applicationId: row.applicationId },
              currentExpiresAt: row.expiresAt,
            }
          : null,
      }),
    );
  }

  for (const row of facts.offersExpired?.items ?? []) {
    const days = daysBetween(row.expiresAt, now);
    items.push(
      item({
        key: `offerExpired:${row.offerId}`,
        kind: "offerExpired",
        fingerprint: row.expiresAt,
        priority: 75,
        href: candidateHref(row.candidateId, row.applicationId),
        values: { candidate: row.name, job: row.job, offer: row.title, days, dueAt: row.expiresAt },
        facts: { job: row.job, daysSinceExpiry: days },
        suggestion: can.manageOffers
          ? {
              action: "extendOffer",
              tool: "extendOfferDeadline",
              input: { offerId: row.offerId, applicationId: row.applicationId },
              currentExpiresAt: row.expiresAt,
            }
          : null,
      }),
    );
  }

  return items;
}

const SECTION_HREF: Record<BriefSection, string> = {
  stalled: "/dashboard/candidates?mine=1&stalled=1",
  feedback: "/dashboard/candidates?queue=review",
  followUps: "/dashboard/tasks?owner=me&due=overdue,today",
};

function sectionTotal(facts: BriefFacts, section: BriefSection): number {
  switch (section) {
    case "stalled":
      return (facts.noMovement?.total ?? 0) + (facts.unowned?.total ?? 0);
    case "feedback":
      return (facts.feedbackIOwe?.total ?? 0) + (facts.feedbackOwed?.total ?? 0);
    case "followUps":
      return (
        (facts.tasks?.total ?? 0) +
        (facts.needsReply?.total ?? 0) +
        (facts.unclosedInterviews?.total ?? 0) +
        (facts.offersExpiring?.total ?? 0) +
        (facts.offersExpired?.total ?? 0)
      );
  }
}

/**
 * Stable, order-independent hash of the shown items (FNV-1a, 32-bit). Used as
 * the AI summary cache key: a new or changed item writes a new summary.
 */
export function briefFactsHash(items: Pick<BriefItem, "key" | "fingerprint">[]): string {
  const text = items
    .map((entry) => `${entry.key}|${entry.fingerprint}`)
    .sort()
    .join("\n");
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * The brief: items grouped by section, highest priority first, dismissed items
 * left out while their facts are unchanged, at most
 * {@link BRIEF_ITEMS_PER_SECTION} per section.
 */
export function buildBrief(
  facts: BriefFacts,
  dismissed: ReadonlyMap<string, string> = new Map(),
): Brief {
  const all = briefItemsFromFacts(facts);
  const visible = all.filter((entry) => dismissed.get(entry.key) !== entry.fingerprint);
  const dismissedCount = new Map<BriefSection, number>();
  for (const entry of all) {
    if (dismissed.get(entry.key) === entry.fingerprint) {
      dismissedCount.set(entry.section, (dismissedCount.get(entry.section) ?? 0) + 1);
    }
  }

  const sections: BriefSectionView[] = [];
  for (const section of BRIEF_SECTIONS) {
    const inSection = visible
      .filter((entry) => entry.section === section)
      .sort((a, b) => b.priority - a.priority || a.key.localeCompare(b.key));
    const total = Math.max(
      inSection.length,
      sectionTotal(facts, section) - (dismissedCount.get(section) ?? 0),
    );
    if (total === 0) continue;
    sections.push({
      section,
      total,
      items: inSection.slice(0, BRIEF_ITEMS_PER_SECTION),
      href: SECTION_HREF[section],
    });
  }

  const shown = sections.flatMap((section) => section.items);
  return {
    generatedAt: facts.now.toISOString(),
    dayKey: facts.dayKey,
    totalItems: sections.reduce((sum, section) => sum + section.total, 0),
    sections,
    factsHash: briefFactsHash(shown),
  };
}

/** Every suggestion is one of the allowed actions; hiring decisions are never proposed. */
export function isAllowedSuggestion(suggestion: BriefSuggestion | null): boolean {
  if (!suggestion) return true;
  return [
    "createFollowUp",
    "assignToMe",
    "remindFeedback",
    "extendOffer",
    "writeFeedback",
    "recordOutcome",
    "openReply",
    "openTask",
  ].includes(suggestion.action);
}
