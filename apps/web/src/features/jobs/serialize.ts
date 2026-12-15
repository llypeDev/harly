import type { Job } from "@harly/db";

import { sanitizeRichHtml } from "@/features/career-page/rich-html";
import type { PublicBoardLinks } from "@/lib/public-board-urls";

import {
  publicJobCustomFields,
  sanitizeStoredValues,
  type CustomFieldDefinitionView,
} from "@/features/custom-fields/shared";

import { parseJobContentSections } from "./config";

/**
 * Job shapes for the REST API, the public API and the embed widget. Pure (no
 * database), so the lifecycle service can build event payloads from it too.
 */

/** Recruiter-authored sections, sanitised and ready to render as HTML. */
export function renderedContentSections(job: Pick<Job, "contentSections">) {
  return parseJobContentSections(job.contentSections).map((section) => ({
    id: section.id,
    title: section.title,
    body: sanitizeRichHtml(section.body, { allowEmbeds: false, placeholder: "" }),
  }));
}

export function serializeJob(job: Job) {
  return {
    id: job.id,
    title: job.title,
    slug: job.slug,
    status: job.status,
    department: job.department,
    location: job.location,
    employmentType: job.employmentType,
    workplaceType: job.workplaceType,
    description: job.description,
    contentSections: renderedContentSections(job),
    requirements: job.requirements,
    benefits: job.benefits,
    keywords: job.keywords,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    currency: job.currency,
    salaryPeriod: job.salaryPeriod,
    validThrough: job.validThrough?.toISOString() ?? null,
    openings: job.openings,
    includeInJobFeeds: job.includeInJobFeeds,
    closedAt: job.closedAt?.toISOString() ?? null,
    closedReason: job.closedReason,
    publishedAt: job.publishedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    /** Every stored custom field value, keyed by field key (secret keys, webhooks). */
    customFields: sanitizeStoredValues(job.customFields),
  };
}

/** Public custom fields as `key → value`, option ids replaced by labels. */
function publicCustomFieldValues(
  job: Job,
  definitions: CustomFieldDefinitionView[],
) {
  return Object.fromEntries(
    publicJobCustomFields(definitions, job.customFields).map((field) => [field.key, field.value]),
  );
}

/**
 * Job shape for publishable (browser-exposed) keys: an allowlist of fields
 * that are already public on the career page. Internal sourcing keywords,
 * hiring bookkeeping, audit timestamps and custom fields not marked public
 * never leave through it.
 */
export function serializeJobForPublishableKey(
  job: Job,
  definitions: CustomFieldDefinitionView[] = [],
) {
  return {
    id: job.id,
    title: job.title,
    slug: job.slug,
    status: job.status,
    department: job.department,
    location: job.location,
    employmentType: job.employmentType,
    workplaceType: job.workplaceType,
    description: job.description,
    contentSections: renderedContentSections(job),
    requirements: job.requirements,
    benefits: job.benefits,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    currency: job.currency,
    salaryPeriod: job.salaryPeriod,
    validThrough: job.validThrough?.toISOString() ?? null,
    publishedAt: job.publishedAt?.toISOString() ?? null,
    customFields: publicCustomFieldValues(job, definitions),
  };
}

/**
 * Serialize a job for the key type that asked for it. Publishable keys need
 * the job definitions to know which custom fields are public; without them
 * no custom field is returned.
 */
export function serializeJobForKey(
  job: Job,
  keyType: "publishable" | "secret",
  definitions: CustomFieldDefinitionView[] = [],
) {
  return keyType === "publishable"
    ? serializeJobForPublishableKey(job, definitions)
    : serializeJob(job);
}

/**
 * Public (unauthenticated) job shape for the embed widget / board API. `links`
 * are the workspace's canonical board URLs (`getPublicBoardLinks`), so the
 * workspace served at the site root answers `/jobs/<slug>`, not `/board/...`.
 */
export function serializePublicJob(
  job: Job,
  links: PublicBoardLinks,
  definitions: CustomFieldDefinitionView[] = [],
) {
  return {
    id: job.id,
    slug: job.slug,
    title: job.title,
    department: job.department,
    location: job.location,
    employmentType: job.employmentType,
    workplaceType: job.workplaceType,
    description: job.description,
    contentSections: renderedContentSections(job),
    requirements: job.requirements,
    benefits: job.benefits,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    currency: job.currency,
    salaryPeriod: job.salaryPeriod,
    publishedAt: job.publishedAt?.toISOString() ?? null,
    /** Only custom fields marked public, with their labels. */
    customFields: publicJobCustomFields(definitions, job.customFields),
    // Public job details (overview) — preferred share / deep-link target.
    hostedJobUrl: links.jobUrl(job.slug),
    // Hosted apply form — only for explicit apply actions.
    hostedApplyUrl: links.applyUrl(job.slug),
    boardUrl: links.boardUrl,
  };
}
