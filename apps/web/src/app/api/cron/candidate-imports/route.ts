import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import {
  purgeEndedImports,
  runCandidateImportWorker,
} from "@/features/candidates/import/service";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "candidate-imports";
/** Well inside the scheduler's 120 s fetch timeout for this job. */
const TIME_BUDGET_MS = 60_000;

/**
 * Continues confirmed candidate imports nobody is driving any more (the
 * drawer was closed, the server restarted), expires imports left unconfirmed
 * for a week and deletes the staged rows of every import that ended.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  const workerId = `${CRON_KEY}:${randomUUID()}`;

  try {
    const result = await runCandidateImportWorker({
      workerId,
      timeBudgetMs: TIME_BUDGET_MS,
    });
    const purged = await purgeEndedImports();
    const counters = { ...result, purged };
    // An import that stops (its job closed, its creator lost access) is an
    // outcome for that import, not a scheduler failure.
    await run.finish("succeeded", counters);
    return NextResponse.json({ ok: true, ...counters });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
