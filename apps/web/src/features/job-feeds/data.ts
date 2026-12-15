import "server-only";

import { and, desc, eq } from "drizzle-orm";

import { db, jobRequisitions, jobs, organization, workspaceSettings } from "@harly/db";

import { normalizeCareerPageConfig } from "@/features/career-page/config";
import { formatCompensation } from "@/features/career-page/job/jobMeta";
import { publicJobVisibilityConditions } from "@/features/jobs/visibility";
import { renderedContentSections } from "@/features/jobs/serialize";
import { requisitionReference } from "@/features/requisitions/shared";
import { translatorFor } from "@/i18n/translator";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { getPublicBoardBase, getPublicBoardLinks } from "@/lib/public-urls";

import {
  JOB_FEED_FORMATS,
  jobFeedPath,
  summarizeJobFeeds,
  type FeedJob,
  type JobFeedContext,
} from "./build";

export type JobFeedSettings = {
  enabled: boolean;
  contactEmail: string | null;
  linkedinCompanyId: string | null;
};

/** The workspace's job feed settings (off when never set). */
export async function getJobFeedSettings(workspaceId: string): Promise<JobFeedSettings> {
  const [row] = await db
    .select({
      enabled: workspaceSettings.jobFeedsEnabled,
      contactEmail: workspaceSettings.jobFeedContactEmail,
      linkedinCompanyId: workspaceSettings.jobFeedLinkedinCompanyId,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return {
    enabled: Boolean(row?.enabled),
    contactEmail: row?.contactEmail ?? null,
    linkedinCompanyId: row?.linkedinCompanyId ?? null,
  };
}

function toFeedJob(
  row: typeof jobs.$inferSelect,
  requisitionNumber: number | null,
): FeedJob {
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    requirements: row.requirements,
    benefits: row.benefits,
    sections: renderedContentSections(row).map((section) => ({ title: section.title ?? null, body: section.body })),
    department: row.department,
    sector: row.sector,
    location: row.location,
    employmentType: row.employmentType,
    workplaceType: row.workplaceType,
    experienceLevel: row.experienceLevel,
    education: row.education,
    keywords: strings(row.keywords),
    salaryMin: row.salaryMin,
    salaryMax: row.salaryMax,
    currency: row.currency,
    salaryPeriod: row.salaryPeriod,
    jobLocationCountry: row.jobLocationCountry,
    jobLocationRegion: row.jobLocationRegion,
    remoteEligibleCountries: strings(row.remoteEligibleCountries),
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    validThrough: row.validThrough,
    includeInJobFeeds: row.includeInJobFeeds,
    requisitionReference: requisitionNumber == null ? null : requisitionReference(requisitionNumber),
  };
}

export type LoadedJobFeed = {
  workspace: { id: string; slug: string; name: string };
  settings: JobFeedSettings;
  jobs: FeedJob[];
  /** Newest change among the listed jobs and the settings, for Last-Modified. */
  lastModified: Date | null;
  /** Everything a builder needs except the `utm_source` and the clock. */
  context: Omit<JobFeedContext, "utmSource" | "now">;
};

/**
 * The open jobs a workspace's feeds may list, with the career site's language
 * and links. Jobs follow the public board's visibility rule (open, published,
 * not expired, not trashed). Returns null when the workspace is unknown.
 */
export async function loadJobFeed(workspaceSlug: string): Promise<LoadedJobFeed | null> {
  const [workspace] = await db
    .select({
      id: organization.id,
      slug: organization.slug,
      name: organization.name,
      config: workspaceSettings.careerPageConfig,
      settingsUpdatedAt: workspaceSettings.updatedAt,
      enabled: workspaceSettings.jobFeedsEnabled,
      contactEmail: workspaceSettings.jobFeedContactEmail,
      linkedinCompanyId: workspaceSettings.jobFeedLinkedinCompanyId,
    })
    .from(organization)
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, organization.id))
    .where(eq(organization.slug, workspaceSlug))
    .limit(1);
  if (!workspace) return null;

  const [rows, links] = await Promise.all([
    db
      .select({ job: jobs, requisitionNumber: jobRequisitions.number })
      .from(jobs)
      .leftJoin(jobRequisitions, eq(jobRequisitions.id, jobs.requisitionId))
      .where(and(eq(jobs.workspaceId, workspace.id), publicJobVisibilityConditions()))
      .orderBy(desc(jobs.publishedAt), desc(jobs.createdAt)),
    getPublicBoardLinks(workspace.slug),
  ]);

  const locale = normalizeCareerPageConfig(workspace.config).language;
  const tBody = translatorFor(locale, "features.careerPage.jobOverviewBody");
  const tMeta = translatorFor(locale, "labels.careerPage.jobMeta");
  const settings: JobFeedSettings = {
    enabled: Boolean(workspace.enabled),
    contactEmail: workspace.contactEmail ?? null,
    linkedinCompanyId: workspace.linkedinCompanyId ?? null,
  };
  const feedJobs = rows.map((row) => toFeedJob(row.job, row.requisitionNumber));
  const lastModified = rows.reduce<Date | null>(
    (latest, row) => (!latest || row.job.updatedAt > latest ? row.job.updatedAt : latest),
    workspace.settingsUpdatedAt ?? null,
  );

  return {
    workspace: { id: workspace.id, slug: workspace.slug, name: workspace.name },
    settings,
    jobs: feedJobs,
    lastModified,
    context: {
      companyName: workspace.name,
      boardUrl: links.boardUrl,
      jobUrl: links.jobUrl,
      contactEmail: settings.contactEmail,
      linkedinCompanyId: settings.linkedinCompanyId,
      labels: { requirements: tBody("requirements"), benefits: tBody("benefits") },
      compensation: (job) => formatCompensation(job, locale, tMeta),
    },
  };
}

/**
 * What the Job feeds settings panel shows: the feed URLs, how many open jobs
 * each feed lists and which are left out, and why.
 */
export async function getJobFeedsPanelData(workspaceId: string) {
  const [workspace] = await db
    .select({ slug: organization.slug })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  if (!workspace) return null;
  const [feed, base] = await Promise.all([
    loadJobFeed(workspace.slug),
    getPublicBoardBase(workspace.slug),
  ]);
  if (!feed) return null;
  const origin = getHarlyPublicOrigin().replace(/\/$/, "");
  const summaries = summarizeJobFeeds(feed.jobs, feed.context.labels);
  const feeds = JOB_FEED_FORMATS.map((format) => {
    const summary = summaries.find((item) => item.format === format)!;
    return { format, url: `${origin}${jobFeedPath(base, format)}`, included: summary.included, excluded: summary.excluded };
  });
  const indeedUrl = feeds.find((item) => item.format === "indeed")!.url;
  return {
    settings: feed.settings,
    feeds,
    exampleSourceUrl: `${indeedUrl}?source=jooble`,
    openJobs: feed.jobs.length,
  };
}
