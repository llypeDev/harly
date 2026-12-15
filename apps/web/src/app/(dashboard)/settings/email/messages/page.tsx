import { EmailMessagesOverview } from "@/features/email-settings/EmailMessagesOverview";
import { getEmailMessagesOverview } from "@/features/email-settings/messages-data";
import { requirePagePermission } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

/** Email & messages → Messages: every email Harly sends and what decides its content. */
export default async function EmailMessagesSettingsPage() {
  await requirePagePermission("templates:manage");
  const overview = await getEmailMessagesOverview();
  return <EmailMessagesOverview overview={overview} />;
}
