import "server-only";

import { and, eq } from "drizzle-orm";

import { db, jobRequisitions, workspaceSettings, type Job } from "@harly/db";

import { requisitionPublishBlocked } from "./shared";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The requisition side of a job's lifecycle, called inside the job's own
 * transaction. Kept apart from the requisition service so the job lifecycle
 * does not import job creation back.
 */

/** True when the workspace requires an approved requisition and this job lacks one. */
export async function requisitionBlocksPublish(
  tx: Tx,
  job: Pick<Job, "workspaceId" | "publishedAt" | "requisitionId">,
): Promise<boolean> {
  if (job.publishedAt) return false;
  const [settings] = await tx
    .select({ required: workspaceSettings.requireRequisitionToPublish })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, job.workspaceId))
    .limit(1);
  if (!settings?.required) return false;
  let status: (typeof jobRequisitions.$inferSelect)["status"] | null = null;
  if (job.requisitionId) {
    const [requisition] = await tx
      .select({ status: jobRequisitions.status })
      .from(jobRequisitions)
      .where(
        and(
          eq(jobRequisitions.id, job.requisitionId),
          eq(jobRequisitions.workspaceId, job.workspaceId),
        ),
      )
      .limit(1);
    status = requisition?.status ?? null;
  }
  return requisitionPublishBlocked({
    required: true,
    publishedBefore: false,
    requisitionStatus: status,
  });
}

/** A job closed as filled fills the approved requisition it came from. */
export async function markRequisitionFilled(
  tx: Tx,
  workspaceId: string,
  requisitionId: string,
  now: Date,
): Promise<void> {
  await tx
    .update(jobRequisitions)
    .set({ status: "filled", updatedAt: now })
    .where(
      and(
        eq(jobRequisitions.id, requisitionId),
        eq(jobRequisitions.workspaceId, workspaceId),
        eq(jobRequisitions.status, "approved"),
      ),
    );
}
