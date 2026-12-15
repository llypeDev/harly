/**
 * Brief wording, shared by Home and the brief email. Takes a translator bound
 * to the `features.briefs` namespace (next-intl's `useTranslations` on the
 * client, `translatorFor` in the email worker). Client-safe.
 */

import type { BriefAction, BriefItem, BriefSection } from "./types";

export type BriefTranslator = (key: string, values?: Record<string, string | number | Date>) => string;

export function briefSectionTitle(t: BriefTranslator, section: BriefSection): string {
  return t(`sections.${section}`);
}

export function briefActionLabel(t: BriefTranslator, action: BriefAction): string {
  return t(`actions.${action}`);
}

/** One line describing the item, e.g. "Ana Soto has been in Interview for 18 days". */
export function briefItemText(t: BriefTranslator, item: BriefItem): string {
  const v = item.values;
  const candidate = v.candidate ?? t("aCandidate");
  const job = v.job ?? "";
  switch (item.kind) {
    case "noMovement":
      return t("items.noMovement", { candidate, stage: v.stage ?? "", days: v.days ?? 0 });
    case "unowned":
      return t("items.unowned", { candidate });
    case "feedbackIOwe":
      return t("items.feedbackIOwe", { candidate });
    case "feedbackOwed":
      return t("items.feedbackOwed", { candidate, teammate: v.teammate ?? t("aTeammate") });
    case "taskDue":
      return v.due === "overdue"
        ? t("items.taskOverdue", { task: v.task ?? "" })
        : t("items.taskToday", { task: v.task ?? "" });
    case "needsReply":
      return v.candidate
        ? t("items.needsReply", { candidate: v.candidate, subject: v.subject ?? "" })
        : t("items.needsReplyUnlinked", { subject: v.subject ?? "" });
    case "interviewUnclosed":
      return t("items.interviewUnclosed", { candidate, interview: v.interview ?? "" });
    case "offerExpiring":
      return t("items.offerExpiring", { candidate, hours: v.hoursLeft ?? 0 });
    case "offerExpired":
      return t("items.offerExpired", { candidate });
    default:
      return job;
  }
}

/** The short context line under an item, e.g. "Backend Engineer · 4 days overdue". */
export function briefItemContext(t: BriefTranslator, item: BriefItem): string {
  const v = item.values;
  const parts: string[] = [];
  if (v.job) parts.push(v.job);
  switch (item.kind) {
    case "noMovement":
      parts.push(t("context.slaDays", { days: v.slaDays ?? 0 }));
      break;
    case "unowned":
      if (v.stage) parts.push(v.stage);
      parts.push(t("context.waitingDays", { days: v.days ?? 0 }));
      break;
    case "feedbackIOwe":
    case "feedbackOwed":
      parts.push(t("context.overdueDays", { days: v.days ?? 0 }));
      break;
    case "taskDue":
      if (v.candidate) parts.push(v.candidate);
      if (v.due === "overdue") parts.push(t("context.overdueDays", { days: v.days ?? 0 }));
      break;
    case "needsReply":
      parts.push(t("context.waitingDays", { days: v.days ?? 0 }));
      break;
    case "interviewUnclosed":
      parts.push(t("context.daysAgo", { days: v.days ?? 0 }));
      break;
    case "offerExpiring":
      if (v.offer) parts.push(v.offer);
      break;
    case "offerExpired":
      parts.push(t("context.daysAgo", { days: v.days ?? 0 }));
      break;
  }
  return parts.filter(Boolean).join(" · ");
}
