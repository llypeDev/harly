import { NextResponse, type NextRequest } from "next/server";
import { isDemoMode } from "@harly/config";

import { runBriefDigests } from "@/features/briefs/digest";
import { authorizeCron } from "@/server/cron-auth";
import { startCronRun } from "@/server/cron-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_KEY = "brief-digests";

/**
 * Sends the daily brief email to members who turned it on, in their morning,
 * once per local day, and only when their brief has something in it. Also
 * forgets old brief dismissals.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeCron(request, CRON_KEY);
  if (!auth.ok) return auth.response;
  const run = startCronRun(CRON_KEY);
  try {
    // The public demo sends no mail.
    if (isDemoMode()) {
      await run.finish("succeeded", { skipped: 1 });
      return NextResponse.json({ ok: true, skipped: "demo" });
    }
    const result = await runBriefDigests();
    await run.finish("succeeded", result);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    await run.finish("failed", {}, error);
    throw error;
  } finally {
    await auth.release();
  }
}
