import { beforeEach, describe, expect, it, vi } from "vitest";

import { requiresSession } from "@/lib/proxy-routes";

const m = vi.hoisted(() => ({
  loadJobFeed: vi.fn(),
  rootSlug: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("./data", () => ({ loadJobFeed: m.loadJobFeed }));
vi.mock("@/lib/public-workspace", () => ({ getPublicWorkspaceSlug: m.rootSlug }));
vi.mock("@/server/api/ratelimit", () => ({
  clientIp: () => "203.0.113.7",
  enforceRateLimit: m.rateLimit,
  rateLimitResultFromError: () => null,
}));

import { serveJobFeed } from "./serve";

function loaded(enabled: boolean) {
  return {
    workspace: { id: "ws1", slug: "acme", name: "Acme" },
    settings: { enabled, contactEmail: null, linkedinCompanyId: null },
    jobs: [],
    lastModified: new Date("2026-12-01T00:00:00Z"),
    context: {
      companyName: "Acme",
      boardUrl: "https://careers.example.test/",
      jobUrl: (slug: string) => `https://careers.example.test/jobs/${slug}`,
      contactEmail: null,
      linkedinCompanyId: null,
      labels: { requirements: "Requirements", benefits: "Benefits" },
      compensation: () => null,
    },
  };
}

describe("serveJobFeed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.rateLimit.mockResolvedValue({ limit: 60, remaining: 59, resetAt: Date.now() + 60_000 });
    m.rootSlug.mockResolvedValue("acme");
  });

  it("is a public path (no staff session needed)", () => {
    expect(requiresSession("/feeds/jobs.xml")).toBe(false);
    expect(requiresSession("/board/acme/feeds/linkedin.xml")).toBe(false);
  });

  it("answers 404 when feeds are off or the workspace is unknown", async () => {
    m.loadJobFeed.mockResolvedValueOnce(loaded(false));
    expect((await serveJobFeed(new Request("https://h.test/feeds/jobs.xml"), "indeed", null)).status).toBe(404);
    m.loadJobFeed.mockResolvedValueOnce(null);
    expect((await serveJobFeed(new Request("https://h.test/board/x/feeds/jobs.xml"), "indeed", "x")).status).toBe(404);
    m.rootSlug.mockResolvedValueOnce(null);
    expect((await serveJobFeed(new Request("https://h.test/feeds/jobs.xml"), "indeed", null)).status).toBe(404);
  });

  it("serves XML with caching headers and honours If-None-Match", async () => {
    m.loadJobFeed.mockResolvedValue(loaded(true));
    const response = await serveJobFeed(new Request("https://h.test/feeds/linkedin.xml"), "linkedin", null);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("public, max-age=900");
    expect(response.headers.get("last-modified")).toBe("Tue, 01 Dec 2026 00:00:00 GMT");
    expect(await response.text()).toContain("<expectedJobCount>0</expectedJobCount>");
    expect(m.loadJobFeed).toHaveBeenCalledWith("acme");

    const etag = response.headers.get("etag")!;
    const again = await serveJobFeed(
      new Request("https://h.test/feeds/linkedin.xml", { headers: { "if-none-match": etag } }),
      "linkedin",
      null,
    );
    expect(again.status).toBe(304);
  });
});
