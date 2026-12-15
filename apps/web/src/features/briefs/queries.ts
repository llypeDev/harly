import "server-only";

import { and, asc, count, desc, eq, exists, gte, inArray, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  interviewFeedbackRequests,
  interviews,
  jobHiringTeam,
  jobs,
  jobStages,
  mailThreads,
  offers,
  tasks,
  user,
} from "@harly/db";

import { getNoMovement } from "@/features/dashboard/no-movement";
import { interviewIsMineSql } from "@/features/interviews/data";
import { interviewTypeLabel } from "@/features/interviews/shared";
import { mailThreadScopeSql } from "@/features/mailbox/data";
import {
  actorHasPermission,
  jobScopeSql,
  taskScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { getTranslations } from "@/i18n/server";

import type { BriefFacts } from "./rules";

/** Rows loaded per kind; totals still count everything. */
const ROWS_PER_KIND = 10;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Interviews that ended this long ago without an outcome are no longer chased here. */
const UNCLOSED_LOOKBACK_DAYS = 14;
/** Offers that expired this long ago are no longer listed. */
const EXPIRED_OFFER_LOOKBACK_DAYS = 7;
/** A sent offer is "expiring" when its respond-by date is this close. */
const OFFER_EXPIRING_HOURS = 48;

type Listed<T> = { total: number; items: T[] };

function fullName(first: string, last: string): string {
  return `${first} ${last}`.trim();
}

/** Applications whose job has me on the hiring team. */
function onMyHiringTeamSql(actor: WorkspaceSearchActor): SQL {
  return exists(
    db
      .select({ id: jobHiringTeam.id })
      .from(jobHiringTeam)
      .where(
        and(
          eq(jobHiringTeam.workspaceId, actor.workspaceId),
          eq(jobHiringTeam.jobId, applications.jobId),
          eq(jobHiringTeam.userId, actor.userId),
        ),
      ),
  );
}

/** Applications I own, or on a job whose hiring team I am on. */
function myOrMyTeamsApplicationSql(actor: WorkspaceSearchActor): SQL {
  return or(eq(applications.ownerId, actor.userId), onMyHiringTeamSql(actor))!;
}

/** Live application, candidate and job, in the actor's workspace and scope. */
function applicationJoins(actor: WorkspaceSearchActor) {
  return {
    candidate: and(
      eq(candidates.workspaceId, actor.workspaceId),
      eq(candidates.id, applications.candidateId),
      isNull(candidates.deletedAt),
    ),
    job: and(eq(jobs.workspaceId, actor.workspaceId), eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)),
  };
}

async function loadUnowned(actor: WorkspaceSearchActor): Promise<Listed<NonNullable<BriefFacts["unowned"]>["items"][number]>> {
  const joins = applicationJoins(actor);
  const where = and(
    eq(applications.workspaceId, actor.workspaceId),
    eq(applications.status, "active"),
    isNull(applications.ownerId),
    onMyHiringTeamSql(actor),
    jobScopeSql(actor),
  );
  const [totalRows, rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(applications)
      .innerJoin(candidates, joins.candidate)
      .innerJoin(jobs, joins.job)
      .where(where),
    db
      .select({
        applicationId: applications.id,
        candidateId: candidates.id,
        first: candidates.firstName,
        last: candidates.lastName,
        job: jobs.title,
        stage: jobStages.name,
        createdAt: applications.createdAt,
      })
      .from(applications)
      .innerJoin(candidates, joins.candidate)
      .innerJoin(jobs, joins.job)
      .leftJoin(
        jobStages,
        and(eq(jobStages.workspaceId, actor.workspaceId), eq(jobStages.id, applications.currentStageId)),
      )
      .where(where)
      .orderBy(asc(applications.createdAt), asc(applications.id))
      .limit(ROWS_PER_KIND),
  ]);
  return {
    total: Number(totalRows[0]?.total ?? 0),
    items: rows.map((row) => ({
      applicationId: row.applicationId,
      candidateId: row.candidateId,
      name: fullName(row.first, row.last),
      job: row.job,
      stage: row.stage ?? "",
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

/** Overdue pending feedback requests, mine or my team's, inside the actor's scope. */
async function loadOverdueFeedback(
  actor: WorkspaceSearchActor,
  now: Date,
  who: "me" | "others",
) {
  const joins = applicationJoins(actor);
  const targetApplication = sql`coalesce(${interviewFeedbackRequests.applicationId}, ${interviews.applicationId})`;
  const interviewJoin = and(
    eq(interviews.workspaceId, actor.workspaceId),
    eq(interviews.id, interviewFeedbackRequests.interviewId),
  );
  const applicationJoin = and(
    eq(applications.workspaceId, actor.workspaceId),
    eq(applications.id, targetApplication),
  );
  const where = and(
    eq(interviewFeedbackRequests.workspaceId, actor.workspaceId),
    eq(interviewFeedbackRequests.status, "pending"),
    lte(interviewFeedbackRequests.dueAt, now),
    eq(applications.status, "active"),
    who === "me"
      ? eq(interviewFeedbackRequests.userId, actor.userId)
      : and(ne(interviewFeedbackRequests.userId, actor.userId), myOrMyTeamsApplicationSql(actor)),
    jobScopeSql(actor),
  );

  const [totalRows, rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(interviewFeedbackRequests)
      .leftJoin(interviews, interviewJoin)
      .innerJoin(applications, applicationJoin)
      .innerJoin(candidates, joins.candidate)
      .innerJoin(jobs, joins.job)
      .where(where),
    db
      .select({
        requestId: interviewFeedbackRequests.id,
        interviewId: interviewFeedbackRequests.interviewId,
        applicationId: applications.id,
        candidateId: candidates.id,
        first: candidates.firstName,
        last: candidates.lastName,
        job: jobs.title,
        reviewerName: user.name,
        dueAt: interviewFeedbackRequests.dueAt,
        remindedAt: interviewFeedbackRequests.remindedAt,
        reminderCount: interviewFeedbackRequests.reminderCount,
        updatedAt: interviewFeedbackRequests.updatedAt,
      })
      .from(interviewFeedbackRequests)
      .leftJoin(interviews, interviewJoin)
      .innerJoin(applications, applicationJoin)
      .innerJoin(candidates, joins.candidate)
      .innerJoin(jobs, joins.job)
      .innerJoin(user, eq(user.id, interviewFeedbackRequests.userId))
      .where(where)
      .orderBy(asc(interviewFeedbackRequests.dueAt), asc(interviewFeedbackRequests.id))
      .limit(ROWS_PER_KIND),
  ]);
  return {
    total: Number(totalRows[0]?.total ?? 0),
    items: rows.map((row) => ({
      requestId: row.requestId,
      interviewId: row.interviewId,
      applicationId: row.applicationId,
      candidateId: row.candidateId,
      name: fullName(row.first, row.last),
      job: row.job,
      reviewerName: row.reviewerName,
      dueAt: row.dueAt.toISOString(),
      remindedAt: row.remindedAt ? row.remindedAt.toISOString() : null,
      reminderCount: row.reminderCount,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

/** My open tasks due today or earlier (by the task's date), inside the task scope. */
async function loadDueTasks(actor: WorkspaceSearchActor, dayKey: string) {
  const where = and(
    eq(tasks.workspaceId, actor.workspaceId),
    isNull(tasks.deletedAt),
    eq(tasks.ownerId, actor.userId),
    inArray(tasks.status, ["pending", "in_progress"]),
    sql`${tasks.dueDate} is not null and to_char(${tasks.dueDate} at time zone 'UTC', 'YYYY-MM-DD') <= ${dayKey}`,
    taskScopeSql(actor),
  );
  const [totalRows, rows] = await Promise.all([
    db.select({ total: count() }).from(tasks).where(where),
    db
      .select({
        taskId: tasks.id,
        title: tasks.title,
        dueDate: tasks.dueDate,
        first: candidates.firstName,
        last: candidates.lastName,
        job: jobs.title,
      })
      .from(tasks)
      .leftJoin(
        candidates,
        and(eq(candidates.id, tasks.candidateId), eq(candidates.workspaceId, tasks.workspaceId), isNull(candidates.deletedAt)),
      )
      .leftJoin(jobs, and(eq(jobs.id, tasks.jobId), eq(jobs.workspaceId, tasks.workspaceId), isNull(jobs.deletedAt)))
      .where(where)
      .orderBy(asc(tasks.dueDate), asc(tasks.id))
      .limit(ROWS_PER_KIND),
  ]);
  return {
    total: Number(totalRows[0]?.total ?? 0),
    items: rows.map((row) => ({
      taskId: row.taskId,
      title: row.title,
      dueDate: row.dueDate!.toISOString(),
      candidateName: row.first && row.last ? fullName(row.first, row.last) : null,
      job: row.job ?? null,
    })),
  };
}

/**
 * Open candidate conversations whose latest message is the candidate's, that
 * are mine: assigned to me, or unassigned and about an application I own.
 */
async function loadNeedsReply(actor: WorkspaceSearchActor) {
  const latestInbound = sql<boolean>`(
    select mm.direction from mail_messages mm
    where mm.thread_id = ${mailThreads.id}
    order by mm.received_at desc limit 1
  ) = 'inbound'`;
  const mine = or(
    eq(mailThreads.ownerId, actor.userId),
    and(
      isNull(mailThreads.ownerId),
      sql`exists (select 1 from ${applications} where ${applications.workspaceId} = ${actor.workspaceId} and ${applications.ownerId} = ${actor.userId} and (${applications.id} = ${mailThreads.applicationId} or (${mailThreads.applicationId} is null and ${applications.candidateId} = ${mailThreads.candidateId})))`,
    ),
  );
  const where = and(
    eq(mailThreads.workspaceId, actor.workspaceId),
    eq(mailThreads.status, "open"),
    latestInbound,
    mine,
    mailThreadScopeSql(actor),
  );
  const [totalRows, rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(mailThreads)
      .leftJoin(candidates, and(eq(candidates.id, mailThreads.candidateId), isNull(candidates.deletedAt)))
      .where(where),
    db
      .select({
        threadId: mailThreads.id,
        subject: mailThreads.subject,
        first: candidates.firstName,
        last: candidates.lastName,
        lastMessageAt: mailThreads.lastMessageAt,
        lastInboundMessageId: sql<string>`(
          select mm.id::text from mail_messages mm
          where mm.thread_id = ${mailThreads.id} and mm.direction = 'inbound'
          order by mm.received_at desc limit 1
        )`,
        lastInboundAt: sql<Date>`(
          select max(mm.received_at) from mail_messages mm
          where mm.thread_id = ${mailThreads.id} and mm.direction = 'inbound'
        )`,
      })
      .from(mailThreads)
      .leftJoin(candidates, and(eq(candidates.id, mailThreads.candidateId), isNull(candidates.deletedAt)))
      .where(where)
      .orderBy(asc(mailThreads.lastMessageAt), asc(mailThreads.id))
      .limit(ROWS_PER_KIND),
  ]);
  return {
    total: Number(totalRows[0]?.total ?? 0),
    items: rows.map((row) => ({
      threadId: row.threadId,
      subject: row.subject,
      candidateName: row.first && row.last ? fullName(row.first, row.last) : null,
      lastInboundAt: new Date(row.lastInboundAt ?? row.lastMessageAt).toISOString(),
      lastInboundMessageId: row.lastInboundMessageId ?? row.threadId,
    })),
  };
}

/**
 * Interviews that ended and are still "scheduled", in the last two weeks, that
 * I sit on or that are about an application I own. Closing one needs
 * interviews:manage.
 */
async function loadUnclosedInterviews(actor: WorkspaceSearchActor, now: Date) {
  const tl = await getTranslations("labels.interviews");
  const joins = applicationJoins(actor);
  const where = and(
    eq(interviews.workspaceId, actor.workspaceId),
    eq(interviews.status, "scheduled"),
    gte(interviews.scheduledAt, new Date(now.getTime() - UNCLOSED_LOOKBACK_DAYS * DAY_MS)),
    sql`${interviews.scheduledAt} + (${interviews.durationMins} * interval '1 minute') < ${now.toISOString()}`,
    or(interviewIsMineSql(actor.userId), eq(applications.ownerId, actor.userId)),
    jobScopeSql(actor),
  );
  const from = () =>
    db
      .select({
        interviewId: interviews.id,
        candidateId: candidates.id,
        applicationId: applications.id,
        first: candidates.firstName,
        last: candidates.lastName,
        job: jobs.title,
        title: interviews.title,
        type: interviews.type,
        scheduledAt: interviews.scheduledAt,
        durationMins: interviews.durationMins,
      })
      .from(interviews)
      .innerJoin(applications, and(eq(applications.workspaceId, actor.workspaceId), eq(applications.id, interviews.applicationId)))
      .innerJoin(candidates, joins.candidate)
      .innerJoin(jobs, joins.job);
  const [totalRows, rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(interviews)
      .innerJoin(applications, and(eq(applications.workspaceId, actor.workspaceId), eq(applications.id, interviews.applicationId)))
      .innerJoin(candidates, joins.candidate)
      .innerJoin(jobs, joins.job)
      .where(where),
    from().where(where).orderBy(desc(interviews.scheduledAt), asc(interviews.id)).limit(ROWS_PER_KIND),
  ]);
  return {
    total: Number(totalRows[0]?.total ?? 0),
    items: rows.map((row) => ({
      interviewId: row.interviewId,
      candidateId: row.candidateId,
      applicationId: row.applicationId,
      name: fullName(row.first, row.last),
      job: row.job,
      label: row.title ?? interviewTypeLabel(row.type, tl),
      endedAt: new Date(row.scheduledAt.getTime() + row.durationMins * 60_000).toISOString(),
    })),
  };
}

/** Offers on applications I own or my team's jobs: sent and expiring soon, or recently expired. */
async function loadOffers(actor: WorkspaceSearchActor, now: Date, which: "expiring" | "expired") {
  const joins = applicationJoins(actor);
  const where = and(
    eq(offers.workspaceId, actor.workspaceId),
    eq(applications.status, "active"),
    which === "expiring"
      ? and(
          eq(offers.status, "sent"),
          gte(offers.expiresAt, now),
          lte(offers.expiresAt, new Date(now.getTime() + OFFER_EXPIRING_HOURS * HOUR_MS)),
        )
      : and(
          eq(offers.status, "expired"),
          gte(offers.expiresAt, new Date(now.getTime() - EXPIRED_OFFER_LOOKBACK_DAYS * DAY_MS)),
        ),
    myOrMyTeamsApplicationSql(actor),
    jobScopeSql(actor),
  );
  const [totalRows, rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(offers)
      .innerJoin(applications, and(eq(applications.workspaceId, actor.workspaceId), eq(applications.id, offers.applicationId)))
      .innerJoin(candidates, joins.candidate)
      .innerJoin(jobs, joins.job)
      .where(where),
    db
      .select({
        offerId: offers.id,
        applicationId: applications.id,
        candidateId: candidates.id,
        first: candidates.firstName,
        last: candidates.lastName,
        job: jobs.title,
        title: offers.title,
        expiresAt: offers.expiresAt,
      })
      .from(offers)
      .innerJoin(applications, and(eq(applications.workspaceId, actor.workspaceId), eq(applications.id, offers.applicationId)))
      .innerJoin(candidates, joins.candidate)
      .innerJoin(jobs, joins.job)
      .where(where)
      .orderBy(which === "expiring" ? asc(offers.expiresAt) : desc(offers.expiresAt), asc(offers.id))
      .limit(ROWS_PER_KIND),
  ]);
  return {
    total: Number(totalRows[0]?.total ?? 0),
    items: rows.map((row) => ({
      offerId: row.offerId,
      applicationId: row.applicationId,
      candidateId: row.candidateId,
      name: fullName(row.first, row.last),
      job: row.job,
      title: row.title,
      expiresAt: row.expiresAt!.toISOString(),
    })),
  };
}

/**
 * Load everything the brief is built from, for one member. Each kind is
 * loaded only when the member holds the permission that reads it, and every
 * query stays inside the member's role scope, so the brief never shows a
 * record the member could not open.
 */
export async function loadBriefFacts(
  actor: WorkspaceSearchActor,
  input: {
    now: Date;
    dayKey: string;
    /** Candidate conversations; left out for API keys, which have no messages scope. */
    includeMessages?: boolean;
  },
): Promise<BriefFacts> {
  const has = (permission: Parameters<typeof actorHasPermission>[1]) => actorHasPermission(actor, permission);
  const { now, dayKey } = input;
  const canSeeCandidates = has("candidates:view");
  const canSeeOffers = has("offers:manage") || has("offers:decide") || has("offers:approve");

  const [
    noMovement,
    unowned,
    feedbackIOwe,
    feedbackOwed,
    dueTasks,
    needsReply,
    unclosedInterviews,
    offersExpiring,
    offersExpired,
  ] = await Promise.all([
    canSeeCandidates ? getNoMovement(actor, { limit: ROWS_PER_KIND }) : null,
    canSeeCandidates ? loadUnowned(actor) : null,
    has("interviews:feedback") ? loadOverdueFeedback(actor, now, "me") : null,
    canSeeCandidates ? loadOverdueFeedback(actor, now, "others") : null,
    has("tasks:read") ? loadDueTasks(actor, dayKey) : null,
    canSeeCandidates && input.includeMessages !== false ? loadNeedsReply(actor) : null,
    has("interviews:manage") ? loadUnclosedInterviews(actor, now) : null,
    canSeeCandidates && canSeeOffers ? loadOffers(actor, now, "expiring") : null,
    canSeeCandidates && canSeeOffers ? loadOffers(actor, now, "expired") : null,
  ]);

  return {
    now,
    dayKey,
    userId: actor.userId,
    can: {
      createTasks: has("tasks:write"),
      editCandidates: has("candidates:edit"),
      collabWrite: has("collab:write"),
      manageOffers: has("offers:manage"),
    },
    noMovement: noMovement
      ? {
          total: noMovement.total,
          items: noMovement.items.map((row) => ({
            applicationId: row.applicationId,
            candidateId: row.candidateId,
            name: row.name,
            job: row.job,
            stage: row.stage,
            stageId: row.stageId,
            stageEnteredAt: row.stageEnteredAt,
            daysInStage: row.daysInStage,
            slaDays: row.slaDays,
          })),
        }
      : null,
    unowned,
    feedbackIOwe: feedbackIOwe
      ? {
          total: feedbackIOwe.total,
          items: feedbackIOwe.items.map((row) => ({
            requestId: row.requestId,
            interviewId: row.interviewId,
            applicationId: row.applicationId,
            candidateId: row.candidateId,
            name: row.name,
            job: row.job,
            dueAt: row.dueAt,
          })),
        }
      : null,
    feedbackOwed,
    tasks: dueTasks,
    needsReply,
    unclosedInterviews,
    offersExpiring,
    offersExpired,
  };
}

