import { redirect } from "next/navigation";

import { EmailSettingsCard } from "@/features/workspaces/EmailSettingsCard";
import { ReplyHandlingSettingsCard } from "@/features/workspaces/ReplyHandlingSettingsCard";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  can,
  requireAnyPagePermission,
  requirePagePermission,
} from "@/features/workspaces/permissions-server";
import {
  getWorkspaceEmailStatus,
  getWorkspaceInboundEmailStatus,
} from "@/lib/email/config";
import { getMailboxStatus } from "@/lib/mailbox/config";

export const dynamic = "force-dynamic";

/**
 * Email & messages → Sending and replies. The section is open to template
 * managers too (they use its Messages and Templates tabs), so they are sent
 * there before the settings:edit guard for the connection settings runs.
 */
export default async function EmailSettingsPage() {
  await requireAnyPagePermission(["settings:edit", "templates:manage"]);
  if (!(await can("settings:edit"))) redirect("/settings/email/messages");
  await requirePagePermission("settings:edit");
  const { organization, role } = await getWorkspaceContext();
  const [status, inboundStatus, mailboxStatus] = await Promise.all([
    getWorkspaceEmailStatus(organization.id),
    getWorkspaceInboundEmailStatus(organization.id),
    getMailboxStatus(organization.id),
  ]);
  const canEdit = role === "owner" || role === "admin";

  return (
    <div className="space-y-6">
      <EmailSettingsCard status={status} canEdit={canEdit} />
      <ReplyHandlingSettingsCard
        mailboxStatus={mailboxStatus}
        inboundStatus={inboundStatus}
        canEdit={canEdit}
      />
    </div>
  );
}
