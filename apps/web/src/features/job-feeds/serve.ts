import "server-only";

import { createHash } from "node:crypto";

import { clientIp, enforceRateLimit, rateLimitResultFromError } from "@/server/api/ratelimit";
import { getPublicWorkspaceSlug } from "@/lib/public-workspace";

import { buildJobFeed, feedSourceParam, type JobFeedFormat } from "./build";
import { loadJobFeed } from "./data";

/** Job sites poll feeds; 15 minutes keeps them fresh without hammering Harly. */
const FEED_MAX_AGE_SECONDS = 900;
const FEED_RATE_LIMIT = { limit: 60, windowMs: 60_000 };

function notFound(): Response {
  return new Response("Not found\n", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * Serve one XML job feed. `workspaceSlug` is null for the workspace served at
 * the site root. Answers 404 when the workspace is unknown or its feeds are
 * off, so a disabled feed looks the same as one that never existed.
 */
export async function serveJobFeed(
  request: Request,
  format: JobFeedFormat,
  workspaceSlug: string | null,
): Promise<Response> {
  try {
    await enforceRateLimit(`public:job-feed:${clientIp(request)}`, FEED_RATE_LIMIT);
  } catch (error) {
    const limit = rateLimitResultFromError(error);
    if (!limit) throw error;
    const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
    return new Response("Rate limit exceeded\n", {
      status: 429,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Retry-After": String(retryAfter) },
    });
  }

  const slug = workspaceSlug ?? (await getPublicWorkspaceSlug());
  if (!slug) return notFound();
  const feed = await loadJobFeed(slug);
  if (!feed || !feed.settings.enabled) return notFound();

  // LinkedIn applications are tagged as LinkedIn; the aggregator feed takes
  // an optional `?source=` so each site can get its own tagged URLs.
  const utmSource =
    format === "linkedin"
      ? "linkedin"
      : feedSourceParam(new URL(request.url).searchParams.get("source"));
  const body = buildJobFeed(format, feed.jobs, { ...feed.context, utmSource, now: new Date() });

  // The ETag ignores the build time, which changes on every request.
  const etag = `"${createHash("sha256")
    .update(body.replace(/<lastBuildDate>.*?<\/lastBuildDate>/, ""))
    .digest("base64url")
    .slice(0, 27)}"`;
  const headers: Record<string, string> = {
    "Content-Type": "application/xml; charset=utf-8",
    "Cache-Control": `public, max-age=${FEED_MAX_AGE_SECONDS}`,
    ETag: etag,
    "X-Robots-Tag": "noindex",
  };
  if (feed.lastModified) headers["Last-Modified"] = feed.lastModified.toUTCString();
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers });
}
