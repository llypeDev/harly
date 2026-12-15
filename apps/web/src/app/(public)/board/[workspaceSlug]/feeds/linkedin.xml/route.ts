import { serveJobFeed } from "@/features/job-feeds/serve";

export const runtime = "nodejs";
// Reads the database on every request; never prerender at build time.
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ workspaceSlug: string }> };

/** GET /board/<slug>/feeds/linkedin.xml: the LinkedIn XML job feed of one workspace. */
export async function GET(request: Request, context: Context) {
  const { workspaceSlug } = await context.params;
  return serveJobFeed(request, "linkedin", workspaceSlug);
}
