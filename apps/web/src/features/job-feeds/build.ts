import sanitizeHtml from "sanitize-html";

/**
 * Public XML job feeds, pure (no database, no request): turning a workspace's
 * open jobs into the two de facto feed formats job sites pull.
 *
 * - `indeed`: the Indeed-style XML (`<source><publisher>…<job>…`) that Indeed
 *   and most job aggregators (Jooble, Adzuna, Talent.com, Careerjet,
 *   Jobrapido…) read.
 * - `linkedin`: LinkedIn's job XML feed (partnerJobId, applyUrl,
 *   workplaceTypes…), per the LinkedIn "XML feeds development guide".
 *
 * Every text value goes into CDATA, so job content can never break the XML.
 * Only what the public career page already shows reaches a feed.
 */

export type JobFeedFormat = "indeed" | "linkedin";

export const JOB_FEED_FORMATS: readonly JobFeedFormat[] = ["indeed", "linkedin"];

/** Path of a feed under a board base (`""` for the root site, `/board/<slug>` otherwise). */
export function jobFeedPath(boardBase: string, format: JobFeedFormat): string {
  return `${boardBase}/feeds/${format === "linkedin" ? "linkedin" : "jobs"}.xml`;
}

/** Why a job open on the career page is not in a feed. */
export type JobFeedExclusion = "optedOut" | "descriptionTooShort" | "missingLocation";

/** The open, public job fields a feed may use. */
export type FeedJob = {
  id: string;
  slug: string;
  title: string;
  description: string;
  requirements: string | null;
  benefits: string | null;
  /** Recruiter sections already sanitised (`renderedContentSections`). */
  sections: { title: string | null; body: string }[];
  department: string | null;
  sector: string | null;
  location: string | null;
  employmentType: "full_time" | "part_time" | "contract" | "internship";
  workplaceType: "remote" | "hybrid" | "onsite";
  experienceLevel: string | null;
  education: string | null;
  keywords: string[];
  salaryMin: number | null;
  salaryMax: number | null;
  currency: string | null;
  salaryPeriod: string | null;
  jobLocationCountry: string | null;
  jobLocationRegion: string | null;
  remoteEligibleCountries: string[];
  publishedAt: Date | null;
  createdAt: Date;
  validThrough: Date | null;
  includeInJobFeeds: boolean;
  /** REQ-0001 when the job was created from a requisition. */
  requisitionReference: string | null;
};

export type JobFeedContext = {
  /** The hiring company, as on the career page. */
  companyName: string;
  /** The career site's board URL. */
  boardUrl: string;
  /** Canonical public URL of a job page. */
  jobUrl: (slug: string) => string;
  /** Optional feed contact (Indeed `email`, LinkedIn `posterEmail`). */
  contactEmail: string | null;
  /** Numeric LinkedIn company id, when set. */
  linkedinCompanyId: string | null;
  /** Section headings in the career site's language. */
  labels: { requirements: string; benefits: string };
  /** Human salary range in the career site's language, or null. */
  compensation: (job: FeedJob) => string | null;
  /** `utm_source` added to job URLs (null keeps the plain URL). */
  utmSource: string | null;
  now: Date;
};

/** LinkedIn rejects descriptions shorter than this (readable characters). */
export const LINKEDIN_MIN_DESCRIPTION_LENGTH = 100;
/** LinkedIn's limit for `partnerJobId`. */
const LINKEDIN_MAX_PARTNER_JOB_ID = 40;
const LINKEDIN_MAX_SKILLS = 10;

// ── XML primitives ──────────────────────────────────────────────────────────

/** Characters XML 1.0 forbids, even inside CDATA. */
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

/** A CDATA section; `]]>` inside the value is split so it cannot end it early. */
export function cdata(value: string): string {
  const clean = value.replace(INVALID_XML_CHARS, "");
  return `<![CDATA[${clean.replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;
}

/** `<name><![CDATA[value]]></name>`, or nothing when the value is empty. */
function element(name: string, value: string | number | null | undefined): string {
  if (value == null) return "";
  const text = String(value).trim();
  if (!text) return "";
  return `<${name}>${cdata(text)}</${name}>`;
}

/** A plain-text element for values that are already safe (numbers, enums). */
function plain(name: string, value: string | number | null | undefined): string {
  if (value == null || value === "") return "";
  const text = String(value).replace(/[<>&]/g, "");
  return `<${name}>${text}</${name}>`;
}

// ── Shared field rules ──────────────────────────────────────────────────────

/** A `?source=` value: lower case letters, digits, `_` and `-`, up to 40. Anything else is ignored. */
export function feedSourceParam(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  return /^[a-z0-9_-]{1,40}$/.test(value) ? value : null;
}

/** The job URL with `utm_source`, so Harly attributes the applications. */
export function trackedJobUrl(url: string, utmSource: string | null): string {
  if (!utmSource) return url;
  const parsed = new URL(url);
  parsed.searchParams.set("utm_source", utmSource);
  return parsed.toString();
}

function readableLength(html: string): number {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#0*160;/gi, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** Stored content is HTML when it starts with a tag, else plain text with line breaks. */
function contentHtml(content: string | null | undefined): string {
  const value = (content ?? "").trim();
  if (!value) return "";
  if (value.startsWith("<")) return value;
  return value
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/**
 * The job body as the career page shows it: the description, then the
 * recruiter's sections, or the requirements and benefits when there are none.
 */
export function composeFeedDescription(job: FeedJob, labels: JobFeedContext["labels"]): string {
  const parts = [contentHtml(job.description)];
  if (job.sections.length > 0) {
    for (const section of job.sections) {
      const body = contentHtml(section.body);
      if (!body) continue;
      if (section.title) parts.push(`<h2>${escapeHtml(section.title)}</h2>`);
      parts.push(body);
    }
  } else {
    if (job.requirements?.trim()) {
      parts.push(`<h2>${escapeHtml(labels.requirements)}</h2>`, contentHtml(job.requirements));
    }
    if (job.benefits?.trim()) {
      parts.push(`<h2>${escapeHtml(labels.benefits)}</h2>`, contentHtml(job.benefits));
    }
  }
  return parts.filter(Boolean).join("");
}

/** Basic formatting for Indeed and the aggregators: no media, styles or scripts. */
export function sanitizeForIndeed(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ["p", "br", "ul", "ol", "li", "b", "strong", "i", "em", "u", "h2", "h3", "h4", "a"],
    allowedAttributes: { a: ["href"] },
    allowedSchemes: ["http", "https", "mailto"],
  }).trim();
}

/** LinkedIn keeps only b, strong, u, i, br, p, ul, li and em; headings become bold paragraphs. */
export function sanitizeForLinkedIn(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ["b", "strong", "u", "i", "br", "p", "ul", "li", "em"],
    allowedAttributes: {},
    transformTags: {
      h1: "strong",
      h2: "strong",
      h3: "strong",
      h4: "strong",
      ol: "ul",
    },
  })
    .replace(/<strong>([^<]*)<\/strong>(?=<(?:p|ul)>)/g, "<p><strong>$1</strong></p>")
    .trim();
}

export type FeedLocation = {
  /** The location as written on the job ("Porto Alegre, RS"). */
  display: string | null;
  city: string | null;
  state: string | null;
  /** ISO 3166-1 alpha-2 when known. */
  country: string | null;
};

/**
 * City, state and country from the job's location text and its structured
 * country and region: "Porto Alegre, RS" → city "Porto Alegre", state "RS".
 */
export function feedLocation(job: Pick<FeedJob, "location" | "jobLocationCountry" | "jobLocationRegion" | "workplaceType" | "remoteEligibleCountries">): FeedLocation {
  const display = job.location?.trim() || null;
  const parts = (display ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  const looksRemote = /^(remote|remoto|remota|à distance|a distancia|télétravail)$/i.test(parts[0] ?? "");
  const city = parts.length > 0 && !looksRemote ? parts[0] : null;
  const state = job.jobLocationRegion?.trim() || (parts.length >= 2 ? parts[1] : null);
  const countryCode = job.jobLocationCountry?.trim().toUpperCase() || null;
  const remoteCountry = job.workplaceType === "remote" ? (job.remoteEligibleCountries[0]?.toUpperCase() ?? null) : null;
  return {
    display,
    city,
    state: state || null,
    country: countryCode && /^[A-Z]{2}$/.test(countryCode) ? countryCode : remoteCountry,
  };
}

const INDEED_JOB_TYPE: Record<FeedJob["employmentType"], string> = {
  full_time: "fulltime",
  part_time: "parttime",
  contract: "contract",
  internship: "internship",
};

const LINKEDIN_JOB_TYPE: Record<FeedJob["employmentType"], string> = {
  full_time: "FULL_TIME",
  part_time: "PART_TIME",
  contract: "CONTRACT",
  internship: "INTERNSHIP",
};

const LINKEDIN_WORKPLACE: Record<FeedJob["workplaceType"], string> = {
  onsite: "On-site",
  hybrid: "Hybrid",
  remote: "Remote",
};

const LINKEDIN_SALARY_PERIOD: Record<string, string> = {
  annual: "YEARLY",
  monthly: "MONTHLY",
  hourly: "HOURLY",
};

/**
 * LinkedIn experience level, only when the job's free-text level starts with a
 * term that maps cleanly ("Senior", "Pleno", "Internship"…); otherwise none.
 */
export function linkedinExperienceLevel(level: string | null | undefined): string | null {
  const first = (level ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[\/·,;|(]/)[0]
    ?.trim();
  if (!first) return null;
  const table: [RegExp, string][] = [
    [/^(intern|internship|estagio|estagiario|pasantia|pasante|stage|stagiaire|praktikum|stagiair)\b/, "INTERNSHIP"],
    [/^(entry|entry[- ]level|junior|jr\.?|trainee|debutant|einsteiger|beginner)\b/, "ENTRY_LEVEL"],
    [/^associate\b/, "ASSOCIATE"],
    [/^(mid|mid[- ]level|middle|pleno|semi[- ]?senior|senior|sr\.?|confirme|medior)\b/, "MID_SENIOR_LEVEL"],
    [/^(director|diretor|diretora|directora|directeur|directrice|direktor)\b/, "DIRECTOR"],
    [/^(executive|executivo|executiva|ejecutivo|ejecutiva|c-level|vp|vice president)\b/, "EXECUTIVE"],
  ];
  for (const [pattern, code] of table) if (pattern.test(first)) return code;
  return null;
}

/** MM/DD/YYYY in UTC, the date format of LinkedIn feeds. */
export function linkedinDate(date: Date): string {
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${mm}/${dd}/${date.getUTCFullYear()}`;
}

/** Why a job is left out of a feed, or null when it is in. */
export function jobFeedExclusion(job: FeedJob, format: JobFeedFormat, labels: JobFeedContext["labels"]): JobFeedExclusion | null {
  if (!job.includeInJobFeeds) return "optedOut";
  if (format === "linkedin") {
    if (readableLength(composeFeedDescription(job, labels)) < LINKEDIN_MIN_DESCRIPTION_LENGTH) {
      return "descriptionTooShort";
    }
    const location = feedLocation(job);
    if (job.workplaceType === "remote") {
      if (!location.country && !location.state) return "missingLocation";
    } else if (!location.city || !location.country) {
      return "missingLocation";
    }
  }
  return null;
}

// ── Feed builders ───────────────────────────────────────────────────────────

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n';

function indeedJob(job: FeedJob, ctx: JobFeedContext): string {
  const location = feedLocation(job);
  const url = trackedJobUrl(ctx.jobUrl(job.slug), ctx.utmSource);
  const description = sanitizeForIndeed(composeFeedDescription(job, ctx.labels));
  return [
    "<job>",
    element("title", job.title),
    element("date", (job.publishedAt ?? job.createdAt).toUTCString()),
    element("referencenumber", job.id),
    element("requisitionid", job.requisitionReference ?? job.id),
    element("url", url),
    element("company", ctx.companyName),
    element("sourcename", ctx.companyName),
    element("city", location.city),
    element("state", location.state),
    element("country", location.country),
    element("email", ctx.contactEmail),
    element("description", description),
    element("salary", ctx.compensation(job)),
    element("education", job.education),
    element("jobtype", INDEED_JOB_TYPE[job.employmentType]),
    element("category", job.department ?? job.sector),
    element("experience", job.experienceLevel),
    job.validThrough ? element("expirationdate", job.validThrough.toUTCString()) : "",
    "</job>",
  ].join("");
}

/** Indeed-style XML: Indeed and most job aggregators read this format. */
export function buildIndeedFeed(jobs: FeedJob[], ctx: JobFeedContext): string {
  const included = jobs.filter((job) => !jobFeedExclusion(job, "indeed", ctx.labels));
  return (
    XML_HEADER +
    "<source>" +
    element("publisher", ctx.companyName) +
    element("publisherurl", ctx.boardUrl) +
    element("lastBuildDate", ctx.now.toUTCString()) +
    included.map((job) => indeedJob(job, ctx)).join("") +
    "</source>\n"
  );
}

function linkedinSalary(job: FeedJob): string {
  const period = job.salaryPeriod ? LINKEDIN_SALARY_PERIOD[job.salaryPeriod] : undefined;
  const currency = job.currency?.trim().toUpperCase();
  if (job.salaryMin == null || job.salaryMax == null || !period || !currency || !/^[A-Z]{3}$/.test(currency)) {
    return "";
  }
  const bound = (name: string, amount: number) =>
    `<${name}>${plain("amount", Math.round(amount))}${plain("currencyCode", currency)}</${name}>`;
  return `<salaries><salary>${bound("highEnd", job.salaryMax)}${bound("lowEnd", job.salaryMin)}${plain("period", period)}${plain("type", "BASE_SALARY")}</salary></salaries>`;
}

function linkedinJob(job: FeedJob, ctx: JobFeedContext): string {
  const location = feedLocation(job);
  const skills = job.keywords.map((skill) => skill.trim()).filter(Boolean).slice(0, LINKEDIN_MAX_SKILLS);
  const companyId = ctx.linkedinCompanyId && /^\d+$/.test(ctx.linkedinCompanyId) ? ctx.linkedinCompanyId : null;
  const experience = linkedinExperienceLevel(job.experienceLevel);
  return [
    "<job>",
    element("partnerJobId", job.id.slice(0, LINKEDIN_MAX_PARTNER_JOB_ID)),
    element("company", ctx.companyName),
    companyId ? plain("companyId", companyId) : "",
    element("title", job.title),
    element("description", sanitizeForLinkedIn(composeFeedDescription(job, ctx.labels))),
    element("applyUrl", trackedJobUrl(ctx.jobUrl(job.slug), ctx.utmSource)),
    element("location", location.display),
    element("city", location.city),
    element("state", location.state),
    element("country", location.country),
    plain("workplaceTypes", LINKEDIN_WORKPLACE[job.workplaceType]),
    plain("jobtype", LINKEDIN_JOB_TYPE[job.employmentType]),
    experience ? plain("experienceLevel", experience) : "",
    linkedinSalary(job),
    plain("listDate", linkedinDate(job.publishedAt ?? job.createdAt)),
    job.validThrough ? plain("expirationDate", linkedinDate(job.validThrough)) : "",
    element("posterEmail", ctx.contactEmail),
    skills.length > 0 ? `<skills>${skills.map((skill) => element("skill", skill)).join("")}</skills>` : "",
    "</job>",
  ].join("");
}

/** LinkedIn job XML (XML feeds development guide). */
export function buildLinkedInFeed(jobs: FeedJob[], ctx: JobFeedContext): string {
  const included = jobs.filter((job) => !jobFeedExclusion(job, "linkedin", ctx.labels));
  return (
    XML_HEADER +
    "<source>" +
    element("lastBuildDate", ctx.now.toUTCString()) +
    element("publisherUrl", ctx.boardUrl) +
    element("publisher", ctx.companyName) +
    plain("expectedJobCount", included.length) +
    included.map((job) => linkedinJob(job, ctx)).join("") +
    "</source>\n"
  );
}

export function buildJobFeed(format: JobFeedFormat, jobs: FeedJob[], ctx: JobFeedContext): string {
  return format === "linkedin" ? buildLinkedInFeed(jobs, ctx) : buildIndeedFeed(jobs, ctx);
}

/** Per-format counts and the jobs left out, for the settings panel. */
export function summarizeJobFeeds(jobs: FeedJob[], labels: JobFeedContext["labels"]) {
  return JOB_FEED_FORMATS.map((format) => {
    const excluded = jobs.flatMap((job) => {
      const reason = jobFeedExclusion(job, format, labels);
      return reason ? [{ id: job.id, title: job.title, reason }] : [];
    });
    return { format, included: jobs.length - excluded.length, excluded };
  });
}
