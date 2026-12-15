/**
 * The proactive brief: what needs the member today, computed from workspace
 * data by rules (no AI involved), always through the member's own permissions
 * and role scope. Client-safe: plain data, no server imports.
 */

export const BRIEF_SECTIONS = ["stalled", "feedback", "followUps"] as const;
export type BriefSection = (typeof BRIEF_SECTIONS)[number];

export const BRIEF_ITEM_KINDS = [
  /** An application I own (or my team's unowned one) past its stage SLA. */
  "noMovement",
  /** An active application on a job whose hiring team I am on, with no owner. */
  "unowned",
  /** Feedback someone asked me for, past its deadline. */
  "feedbackIOwe",
  /** Feedback a teammate owes on an application I own or on my team's job. */
  "feedbackOwed",
  /** A task of mine that is overdue or due today. */
  "taskDue",
  /** A candidate conversation whose latest message is the candidate's. */
  "needsReply",
  /** An interview that ended and still has no outcome. */
  "interviewUnclosed",
  /** A sent offer whose respond-by date is within 48 hours. */
  "offerExpiring",
  /** An offer that expired in the last week while the application is still active. */
  "offerExpired",
] as const;
export type BriefItemKind = (typeof BRIEF_ITEM_KINDS)[number];

export const BRIEF_SECTION_OF: Record<BriefItemKind, BriefSection> = {
  noMovement: "stalled",
  unowned: "stalled",
  feedbackIOwe: "feedback",
  feedbackOwed: "feedback",
  taskDue: "followUps",
  needsReply: "followUps",
  interviewUnclosed: "followUps",
  offerExpiring: "followUps",
  offerExpired: "followUps",
};

/**
 * What a suggestion does. Only these are ever proposed: the brief never
 * proposes moving, rejecting or hiring a candidate, or deciding an offer.
 * `confirm` actions write only after the member confirms them, through the
 * same confirm-before-write path as the assistant; `link` actions open the
 * screen where the member does it themselves.
 */
export const BRIEF_ACTIONS = [
  "createFollowUp",
  "assignToMe",
  "remindFeedback",
  "extendOffer",
  "writeFeedback",
  "recordOutcome",
  "openReply",
  "openTask",
] as const;
export type BriefAction = (typeof BRIEF_ACTIONS)[number];

/** Agent write tools a brief suggestion may route through. */
export const BRIEF_WRITE_TOOLS = [
  "createTask",
  "assignApplicationOwner",
  "remindFeedback",
  "extendOfferDeadline",
] as const;
export type BriefWriteTool = (typeof BRIEF_WRITE_TOOLS)[number];

export type BriefSuggestion =
  | {
      action: "createFollowUp" | "assignToMe" | "remindFeedback";
      tool: BriefWriteTool;
      input: Record<string, string | null>;
    }
  | {
      /** Needs a new respond-by date from the member before it can be confirmed. */
      action: "extendOffer";
      tool: "extendOfferDeadline";
      input: { offerId: string; applicationId: string };
      currentExpiresAt: string | null;
    }
  | {
      action: "writeFeedback" | "recordOutcome" | "openReply" | "openTask";
      href: string;
    };

/**
 * One thing that needs the member. `values` holds the display facts (names,
 * job, stage, counts); `facts` holds only the non-identifying facts the AI
 * summary may use (job title, stage name, numbers), never names or contacts.
 */
export type BriefItem = {
  /** Stable id: `${kind}:${recordId}`. */
  key: string;
  kind: BriefItemKind;
  section: BriefSection;
  /** The facts that put the item in the brief; a dismissal holds until they change. */
  fingerprint: string;
  /** Higher first. */
  priority: number;
  href: string;
  values: {
    candidate?: string;
    job?: string;
    stage?: string;
    teammate?: string;
    task?: string;
    subject?: string;
    interview?: string;
    offer?: string;
    /** Days past the deadline, in stage, or waiting. */
    days?: number;
    /** Days allowed in the stage (SLA). */
    slaDays?: number;
    /** Hours left before an offer expires. */
    hoursLeft?: number;
    /** ISO due date or deadline. */
    dueAt?: string;
    /** "overdue" or "today" for tasks. */
    due?: "overdue" | "today";
  };
  facts: Record<string, string | number>;
  suggestion: BriefSuggestion | null;
};

export type BriefSectionView = {
  section: BriefSection;
  /** Every matching item, including those trimmed from `items` and dismissed ones excluded. */
  total: number;
  items: BriefItem[];
  /** Where to see all of them. */
  href: string;
};

export type Brief = {
  generatedAt: string;
  /** Local day of the member, "yyyy-mm-dd". */
  dayKey: string;
  totalItems: number;
  sections: BriefSectionView[];
  /** Hash of the shown items' keys and fingerprints; the AI summary cache key. */
  factsHash: string;
};

/** A brief summary sentence, grounded in the items it names. */
export type BriefSummary = {
  sentences: Array<{ text: string; itemKeys: string[] }>;
  source: "ai";
};
