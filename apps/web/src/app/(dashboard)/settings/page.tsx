import { redirect } from "next/navigation";

import { CompanyBrandingSection } from "@/features/workspaces/CompanyBrandingSection";
import { getWorkspaceSettingsData } from "@/features/workspaces/data";
import { can, requirePagePermission } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  // DSAR reviewers and template managers can enter Settings from the app
  // sidebar, but should land on the one section they can use rather than
  // company settings.
  if (!(await can("settings:edit"))) {
    if (await can("dsar:manage")) redirect("/settings/legal");
    if (await can("templates:manage")) redirect("/settings/email/messages");
  }
  await requirePagePermission("settings:edit");
  const { context, branding } = await getWorkspaceSettingsData();

  // Hiring policies (blind feedback, rejection reasons, candidate photos)
  // live in Settings → Hiring.
  return <CompanyBrandingSection workspace={branding} currentRole={context.role} />;
}
