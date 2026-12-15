import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  applications,
  candidates,
  db,
  interviewFeedbackRequests,
  interviews,
  jobs,
  user,
} from "@harly/db";

import { canRemindFeedback } from "@/features/briefs/rules";
import { listOverdueFeedbackRequests } from "@/features/interviews/feedback-requests";
import { deliverFeedbackNudge } from "@/features/interviews/reminders";
import { jobsAccessibleToMember } from "@/features/jobs/member-access";
import { logAuditEvent } from "@/lib/audit-log";

import { requestApplicationFeedback } from "./feedback-requests";

export type FeedbackReminderTarget = {
  requestId: string;
  applicationId: string;
  interviewId: string | null;
  reviewerId: string;
  reviewerName: string;
  candidateName: string;
  jobTitle: string;
  dueAt: Date;
  remindedAt: Date | null;
  reminderCount: number;
  updatedAt: Date;
  note: string | null;
};

/**
 * Load an overdue, pending feedback request on an application the actor may
 * collaborate on. Unknown, answered and out-of-scope requests answer the same
 * way.
 */
export async function loadFeedbackReminderTarget(input: {
  workspaceId: string;
  actorUserId: string;
  requestId: string;
  applicationId: string;
  now?: Date;
}): Promise<FeedbackReminderTarget> {
  const now = input.now ?? new Date();
  const [row] = await db
    .select({
      requestId: interviewFeedbackRequests.id,
      applicationId: applications.id,
      interviewId: interviewFeedbackRequests.interviewId,
      reviewerId: interviewFeedbackRequests.userId,
      reviewerName: user.name,
      candidateFirst: candidates.firstName,
      candidateLast: candidates.lastName,
      jobId: jobs.id,
      jobDepartment: jobs.department,
      jobRegion: jobs.jobLocationRegion,
      jobTitle: jobs.title,
      dueAt: interviewFeedbackRequests.dueAt,
      status: interviewFeedbackRequests.status,
      remindedAt: interviewFeedbackRequests.remindedAt,
      reminderCount: interviewFeedbackRequests.reminderCount,
      updatedAt: interviewFeedbackRequests.updatedAt,
      note: interviewFeedbackRequests.note,
    })
    .from(interviewFeedbackRequests)
    .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
    .innerJoin(
      applications,
      and(
        eq(applications.workspaceId, input.workspaceId),
        eq(applications.id, sql`coalesce(${interviewFeedbackRequests.applicationId}, ${interviews.applicationId})`),
      ),
    )
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(user, eq(user.id, interviewFeedbackRequests.userId))
    .where(
      and(
        eq(interviewFeedbackRequests.workspaceId, input.workspaceId),
        eq(interviewFeedbackRequests.id, input.requestId),
      ),
    )
    .limit(1);

  const notFound = () => ApiError.notFound("Feedback request not found.");
  if (!row || row.applicationId !== input.applicationId) throw notFound();
  const accessible = await jobsAccessibleToMember({
    workspaceId: input.workspaceId,
    userId: input.actorUserId,
    permission: "collab:write",
    targets: [{ id: row.jobId, department: row.jobDepartment, region: row.jobRegion }],
  });
  if (!accessible.has(row.jobId)) throw notFound();
  if (row.status !== "pending") throw ApiError.conflict("This feedback has already been given or the request was closed.");
  if (row.dueAt.getTime() > now.getTime()) throw ApiError.conflict("This feedback is not overdue yet.");
  if (row.reviewerId === input.actorUserId) throw ApiError.unprocessable("You cannot remind yourself.");

  return {
    requestId: row.requestId,
    applicationId: row.applicationId,
    interviewId: row.interviewId,
    reviewerId: row.reviewerId,
    reviewerName: row.reviewerName,
    candidateName: `${row.candidateFirst} ${row.candidateLast}`.trim(),
    jobTitle: row.jobTitle,
    dueAt: row.dueAt,
    remindedAt: row.remindedAt,
    reminderCount: row.reminderCount,
    updatedAt: row.updatedAt,
    note: row.note,
  };
}

/**
 * Remind a teammate of overdue feedback, now. An interview request gets the
 * same nudge the scheduler sends (in the app and by email), under the same
 * rules: at most once a day and three times. A request made from the profile
 * is asked again, which sets a new deadline, at most once a day.
 */
export async function remindOverdueFeedback(input: {
  workspaceId: string;
  actorUserId: string;
  requestId: string;
  applicationId: string;
  now?: Date;
}): Promise<{ kind: "reminded" | "reasked"; reviewerName: string }> {
  const now = input.now ?? new Date();
  const target = await loadFeedbackReminderTarget({ ...input, now });
  const eligible = canRemindFeedback(
    {
      interviewId: target.interviewId,
      remindedAt: target.remindedAt?.toISOString() ?? null,
      reminderCount: target.reminderCount,
      updatedAt: target.updatedAt.toISOString(),
    },
    now,
  );
  if (!eligible) {
    throw ApiError.conflict("A reminder was sent recently, or the limit of reminders was reached.");
  }

  let kind: "reminded" | "reasked";
  if (target.interviewId) {
    const [request] = await listOverdueFeedbackRequests(now, 1, {
      workspaceId: input.workspaceId,
      requestIds: [target.requestId],
    });
    if (!request) throw ApiError.conflict("A reminder was sent recently, or the limit of reminders was reached.");
    await deliverFeedbackNudge(request, now);
    kind = "reminded";
  } else {
    await requestApplicationFeedback({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      applicationId: target.applicationId,
      reviewerIds: [target.reviewerId],
      note: target.note,
      dueAt: null,
    });
    kind = "reasked";
  }

  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actorUserId,
    action: "feedback.reminder_sent",
    resourceType: "application",
    resourceId: target.applicationId,
    metadata: { requestId: target.requestId, kind },
  });
  return { kind, reviewerName: target.reviewerName };
}
