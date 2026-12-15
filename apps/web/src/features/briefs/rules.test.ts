import { describe, expect, it } from "vitest";

import {
  BRIEF_ITEMS_PER_SECTION,
  briefFactsHash,
  briefItemsFromFacts,
  buildBrief,
  canRemindFeedback,
  isAllowedSuggestion,
  type BriefFacts,
} from "./rules";

const NOW = new Date("2026-12-15T10:00:00.000Z");
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const ahead = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

function emptyFacts(overrides: Partial<BriefFacts> = {}): BriefFacts {
  return {
    now: NOW,
    dayKey: "2026-12-15",
    userId: "user-me",
    can: { createTasks: true, editCandidates: true, collabWrite: true, manageOffers: true },
    noMovement: null,
    unowned: null,
    feedbackIOwe: null,
    feedbackOwed: null,
    tasks: null,
    needsReply: null,
    unclosedInterviews: null,
    offersExpiring: null,
    offersExpired: null,
    ...overrides,
  };
}

function fullFacts(): BriefFacts {
  return emptyFacts({
    noMovement: {
      total: 1,
      items: [
        {
          applicationId: ID(1),
          candidateId: ID(2),
          name: "Ana Soto",
          job: "Backend Engineer",
          stage: "Interview",
          stageId: ID(3),
          stageEnteredAt: ago(20 * DAY),
          daysInStage: 20,
          slaDays: 14,
        },
      ],
    },
    unowned: {
      total: 1,
      items: [
        { applicationId: ID(4), candidateId: ID(5), name: "Bo Lin", job: "Designer", stage: "Applied", createdAt: ago(3 * DAY) },
      ],
    },
    feedbackIOwe: {
      total: 1,
      items: [
        {
          requestId: ID(6),
          interviewId: ID(7),
          applicationId: ID(1),
          candidateId: ID(2),
          name: "Ana Soto",
          job: "Backend Engineer",
          dueAt: ago(2 * DAY),
        },
      ],
    },
    feedbackOwed: {
      total: 1,
      items: [
        {
          requestId: ID(8),
          interviewId: ID(9),
          applicationId: ID(4),
          candidateId: ID(5),
          name: "Bo Lin",
          job: "Designer",
          reviewerName: "Cam Diaz",
          dueAt: ago(DAY),
          remindedAt: null,
          reminderCount: 0,
          updatedAt: ago(3 * DAY),
        },
      ],
    },
    tasks: {
      total: 2,
      items: [
        { taskId: ID(10), title: "Call references", dueDate: "2026-12-13T00:00:00.000Z", candidateName: null, job: null },
        { taskId: ID(11), title: "Send test", dueDate: "2026-12-15T00:00:00.000Z", candidateName: "Ana Soto", job: "Backend Engineer" },
      ],
    },
    needsReply: {
      total: 1,
      items: [
        { threadId: ID(12), subject: "Question", candidateName: "Bo Lin", lastInboundAt: ago(DAY), lastInboundMessageId: ID(13) },
      ],
    },
    unclosedInterviews: {
      total: 1,
      items: [
        {
          interviewId: ID(14),
          candidateId: ID(2),
          applicationId: ID(1),
          name: "Ana Soto",
          job: "Backend Engineer",
          label: "Technical",
          endedAt: ago(DAY),
        },
      ],
    },
    offersExpiring: {
      total: 1,
      items: [
        {
          offerId: ID(15),
          applicationId: ID(4),
          candidateId: ID(5),
          name: "Bo Lin",
          job: "Designer",
          title: "Designer",
          expiresAt: ahead(10 * HOUR),
        },
      ],
    },
    offersExpired: {
      total: 1,
      items: [
        {
          offerId: ID(16),
          applicationId: ID(1),
          candidateId: ID(2),
          name: "Ana Soto",
          job: "Backend Engineer",
          title: "Backend Engineer",
          expiresAt: ago(2 * DAY),
        },
      ],
    },
  });
}

describe("briefItemsFromFacts", () => {
  it("turns every kind of fact into an item in its section", () => {
    const items = briefItemsFromFacts(fullFacts());
    const byKind = Object.fromEntries(items.map((entry) => [entry.key, entry.section]));
    expect(byKind[`noMovement:${ID(1)}`]).toBe("stalled");
    expect(byKind[`unowned:${ID(4)}`]).toBe("stalled");
    expect(byKind[`feedbackIOwe:${ID(6)}`]).toBe("feedback");
    expect(byKind[`feedbackOwed:${ID(8)}`]).toBe("feedback");
    expect(byKind[`taskDue:${ID(10)}`]).toBe("followUps");
    expect(byKind[`needsReply:${ID(12)}`]).toBe("followUps");
    expect(byKind[`interviewUnclosed:${ID(14)}`]).toBe("followUps");
    expect(byKind[`offerExpiring:${ID(15)}`]).toBe("followUps");
    expect(byKind[`offerExpired:${ID(16)}`]).toBe("followUps");
  });

  it("proposes one allowed action per item and never a hiring decision", () => {
    const items = briefItemsFromFacts(fullFacts());
    const actions = Object.fromEntries(items.map((entry) => [entry.kind, entry.suggestion?.action ?? null]));
    expect(actions).toMatchObject({
      noMovement: "createFollowUp",
      unowned: "assignToMe",
      feedbackIOwe: "writeFeedback",
      feedbackOwed: "remindFeedback",
      taskDue: "openTask",
      needsReply: "openReply",
      interviewUnclosed: "recordOutcome",
      offerExpiring: "extendOffer",
      offerExpired: "extendOffer",
    });
    for (const entry of items) {
      expect(isAllowedSuggestion(entry.suggestion)).toBe(true);
      const serialized = JSON.stringify(entry.suggestion ?? {});
      expect(serialized).not.toMatch(/moveCandidateStage|rejectCandidate|decideOffer|hire/i);
    }
  });

  it("only proposes writes the member may make", () => {
    const facts = fullFacts();
    facts.can = { createTasks: false, editCandidates: false, collabWrite: false, manageOffers: false };
    const items = briefItemsFromFacts(facts);
    for (const entry of items) {
      if (entry.suggestion) expect("href" in entry.suggestion).toBe(true);
    }
  });

  it("assigns to the member themselves", () => {
    const unowned = briefItemsFromFacts(fullFacts()).find((entry) => entry.kind === "unowned")!;
    expect(unowned.suggestion).toMatchObject({ tool: "assignApplicationOwner", input: { applicationId: ID(4), ownerId: "user-me" } });
  });

  it("tells overdue tasks from tasks due today", () => {
    const tasks = briefItemsFromFacts(fullFacts()).filter((entry) => entry.kind === "taskDue");
    expect(tasks.find((entry) => entry.key === `taskDue:${ID(10)}`)!.values.due).toBe("overdue");
    expect(tasks.find((entry) => entry.key === `taskDue:${ID(11)}`)!.values.due).toBe("today");
  });

  it("keeps names out of the facts the AI may see", () => {
    for (const entry of briefItemsFromFacts(fullFacts())) {
      const facts = JSON.stringify(entry.facts);
      expect(facts).not.toContain("Ana Soto");
      expect(facts).not.toContain("Bo Lin");
      expect(facts).not.toContain("Cam Diaz");
    }
  });
});

describe("canRemindFeedback", () => {
  const base = { interviewId: ID(1), remindedAt: null, reminderCount: 0, updatedAt: ago(3 * DAY) };

  it("reminds interview feedback at most once a day and three times", () => {
    expect(canRemindFeedback(base, NOW)).toBe(true);
    expect(canRemindFeedback({ ...base, remindedAt: ago(2 * HOUR) }, NOW)).toBe(false);
    expect(canRemindFeedback({ ...base, remindedAt: ago(25 * HOUR), reminderCount: 2 }, NOW)).toBe(true);
    expect(canRemindFeedback({ ...base, remindedAt: ago(25 * HOUR), reminderCount: 3 }, NOW)).toBe(false);
  });

  it("asks again for profile feedback at most once a day", () => {
    const adHoc = { ...base, interviewId: null };
    expect(canRemindFeedback(adHoc, NOW)).toBe(true);
    expect(canRemindFeedback({ ...adHoc, updatedAt: ago(HOUR) }, NOW)).toBe(false);
    expect(canRemindFeedback({ ...adHoc, remindedAt: ago(HOUR) }, NOW)).toBe(false);
  });

  it("leaves the reminder out of the brief when it is not allowed", () => {
    const facts = fullFacts();
    facts.feedbackOwed!.items[0]!.remindedAt = ago(HOUR);
    const owed = briefItemsFromFacts(facts).find((entry) => entry.kind === "feedbackOwed")!;
    expect(owed.suggestion).toBeNull();
  });
});

describe("buildBrief", () => {
  it("orders sections, counts every item and puts the most urgent first", () => {
    const brief = buildBrief(fullFacts());
    expect(brief.sections.map((section) => section.section)).toEqual(["stalled", "feedback", "followUps"]);
    expect(brief.totalItems).toBe(10);
    const followUps = brief.sections.find((section) => section.section === "followUps")!;
    expect(followUps.items[0]!.kind).toBe("offerExpiring");
  });

  it("trims each section but keeps the real total", () => {
    const facts = emptyFacts({
      tasks: {
        total: 12,
        items: Array.from({ length: 10 }, (_, index) => ({
          taskId: ID(100 + index),
          title: `Task ${index}`,
          dueDate: "2026-12-10T00:00:00.000Z",
          candidateName: null,
          job: null,
        })),
      },
    });
    const section = buildBrief(facts).sections[0]!;
    expect(section.items).toHaveLength(BRIEF_ITEMS_PER_SECTION);
    expect(section.total).toBe(12);
  });

  it("hides a dismissed item until its facts change", () => {
    const facts = fullFacts();
    const key = `noMovement:${ID(1)}`;
    const original = briefItemsFromFacts(facts).find((entry) => entry.key === key)!;
    const dismissed = new Map([[key, original.fingerprint]]);
    expect(buildBrief(facts, dismissed).sections.flatMap((section) => section.items).some((entry) => entry.key === key)).toBe(false);

    facts.noMovement!.items[0]!.stageId = ID(99);
    expect(buildBrief(facts, dismissed).sections.flatMap((section) => section.items).some((entry) => entry.key === key)).toBe(true);
  });

  it("is empty when nothing needs the member", () => {
    const brief = buildBrief(emptyFacts());
    expect(brief.totalItems).toBe(0);
    expect(brief.sections).toEqual([]);
  });

  it("hashes the shown items regardless of order", () => {
    const a = briefFactsHash([{ key: "a", fingerprint: "1" }, { key: "b", fingerprint: "2" }]);
    const b = briefFactsHash([{ key: "b", fingerprint: "2" }, { key: "a", fingerprint: "1" }]);
    const c = briefFactsHash([{ key: "a", fingerprint: "1" }, { key: "b", fingerprint: "3" }]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
