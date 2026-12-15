import { serveJobFeed } from "@/features/job-feeds/serve";

export const runtime = "nodejs";
// Reads the database on every request; never prerender at build time.
export const dynamic = "force-dynamic";

/** GET /feeds/jobs.xml: the Indeed-format (Indeed and job aggregators) XML job feed of the workspace served at the site root. */
export function GET(request: Request) {
  return serveJobFeed(request, "indeed", null);
}
