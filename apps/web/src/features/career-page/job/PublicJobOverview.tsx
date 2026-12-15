import type { getPublicJobDetail } from "@/features/jobs/data";

import { canonicalBoardLinks, jobPostingJsonLd, serializeJsonLd } from "../seo";
import { JobChrome } from "./JobChrome";
import { JobOverviewBody } from "./JobOverviewBody";
import { effectiveRounded } from "../theme";
import { resolveNotices } from "@/features/compliance/config";
import { normalizeJobApplicationConfig } from "@/features/jobs/config";
import { listCustomFieldDefinitions } from "@/features/custom-fields/data";
import { publicJobCustomFields } from "@/features/custom-fields/shared";

type PublicJobDetail = NonNullable<Awaited<ReturnType<typeof getPublicJobDetail>>>;

/**
 * The public job overview, shared by the root site (`/jobs/[slug]`) and the
 * workspace board (`/board/[workspaceSlug]/jobs/[jobSlug]`) so both emit the
 * same markup and the same JobPosting structured data.
 */
export async function PublicJobOverview({
  detail,
  boardRoot,
  portalEnabled,
}: {
  detail: PublicJobDetail;
  boardRoot: string;
  portalEnabled: boolean;
}) {
  const { job, workspace, config, compliance } = detail;
  const notices = resolveNotices(
    compliance,
    normalizeJobApplicationConfig(job.applicationConfig).compliance,
    "job",
  );
  // Only fields an admin marked public reach the page; nothing else is loaded into it.
  const customFields = publicJobCustomFields(
    await listCustomFieldDefinitions(workspace.id, { entity: "job" }),
    job.customFields,
  );
  const jsonLd = config.seo.indexable
    ? jobPostingJsonLd(workspace, job, (await canonicalBoardLinks(workspace.slug)).jobUrl(job.slug))
    : null;

  return (
    <>
      {jsonLd ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
        />
      ) : null}
      <JobChrome
        config={config}
        workspace={workspace}
        job={job}
        boardRoot={boardRoot}
        activeTab="overview"
        portalEnabled={portalEnabled}
      >
        <JobOverviewBody
          job={job}
          process={config.process}
          accent={config.theme.accent ?? workspace.primaryColor ?? undefined}
          rounded={effectiveRounded(config)}
          notices={notices}
          customFields={customFields}
        />
      </JobChrome>
    </>
  );
}
