import type { ReactNode } from "react";

import { EmailSettingsTabs } from "@/features/email-settings/EmailSettingsTabs";
import { visibleEmailSettingsTabs } from "@/features/email-settings/tabs";
import {
  getCurrentPermissions,
  requireAnyPagePermission,
} from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

/**
 * Settings → Email & messages: one section for sending, messages, templates
 * and delivery. The tabs show only what the viewer may open; each page still
 * guards itself.
 */
export default async function EmailSettingsLayout({ children }: { children: ReactNode }) {
  await requireAnyPagePermission(["settings:edit", "templates:manage"]);
  const tabs = visibleEmailSettingsTabs(await getCurrentPermissions()).map(({ href, key }) => ({ href, key }));
  return (
    <div>
      <EmailSettingsTabs tabs={tabs} />
      {children}
    </div>
  );
}
