import { BlindFeedbackSettingsCard } from "@/features/workspaces/BlindFeedbackSettingsCard";
import { GravatarSettingsCard } from "@/features/workspaces/GravatarSettingsCard";
import { ResumePhotoSettingsCard } from "@/features/workspaces/ResumePhotoSettingsCard";
import { CustomFieldsCard } from "@/features/custom-fields/CustomFieldsCard";
import { listCustomFieldDefinitions } from "@/features/custom-fields/data";
import { RejectionReasonsCard } from "@/features/rejection-reasons/RejectionReasonsCard";
import { listRejectionReasons } from "@/features/rejection-reasons/data";
import { getWorkspaceHiringCompliance } from "@/features/compliance/data";
import { HiringNoticesSettingsCard } from "@/features/compliance/HiringNoticesSettingsCard";
import { SelfIdentificationSettingsCard } from "@/features/compliance/SelfIdentificationSettingsCard";
import { getWorkspaceSettingsData } from "@/features/workspaces/data";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { RequireRequisitionSettingsCard } from "@/features/requisitions/RequireRequisitionSettingsCard";
import { getRequireRequisitionSetting } from "@/features/requisitions/service";

export const dynamic = "force-dynamic";

/**
 * Hiring policies: how feedback is shared, why candidates are rejected,
 * custom fields on candidates and jobs, whether jobs need a requisition, candidate photos, voluntary
 * self-identification and hiring notices.
 */
export default async function HiringSettingsPage() {
  await requirePagePermission("settings:edit");
  const { context, branding } = await getWorkspaceSettingsData();
  const [rejectionReasons, compliance, customFields, requireRequisition] = await Promise.all([
    listRejectionReasons(context.organization.id, { includeArchived: true }),
    getWorkspaceHiringCompliance(context.organization.id),
    listCustomFieldDefinitions(context.organization.id),
    getRequireRequisitionSetting(context.organization.id),
  ]);

  return (
    <div className="space-y-6">
      <BlindFeedbackSettingsCard enabled={branding.blindFeedbackEnabled} />
      <RejectionReasonsCard reasons={rejectionReasons} />
      <CustomFieldsCard definitions={customFields} />
      <RequireRequisitionSettingsCard enabled={requireRequisition} />
      <GravatarSettingsCard enabled={branding.gravatarEnabled} />
      <ResumePhotoSettingsCard enabled={branding.useResumePhoto} />
      <SelfIdentificationSettingsCard settings={compliance.selfIdentification} />
      <HiringNoticesSettingsCard notices={compliance.notices} companyName={context.organization.name} />
    </div>
  );
}
