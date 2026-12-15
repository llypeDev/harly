import type { Permission } from "@/features/workspaces/permissions";

/**
 * The tabs of Settings → Email & messages, with the permission each tab's page
 * guards on. Sending and replies, and Delivery, show candidate addresses and
 * provider settings (`settings:edit`); Messages and Templates are for anyone
 * who manages email templates (`templates:manage`).
 */
export const EMAIL_SETTINGS_TABS = [
  { href: "/settings/email", key: "sending", permission: "settings:edit" },
  { href: "/settings/email/messages", key: "messages", permission: "templates:manage" },
  { href: "/settings/email/templates", key: "templates", permission: "templates:manage" },
  { href: "/settings/email/delivery", key: "delivery", permission: "settings:edit" },
] as const satisfies ReadonlyArray<{ href: string; key: string; permission: Permission }>;

export type EmailSettingsTabKey = (typeof EMAIL_SETTINGS_TABS)[number]["key"];

/** Tabs the viewer may open, in display order. */
export function visibleEmailSettingsTabs(permissions: readonly Permission[]) {
  return EMAIL_SETTINGS_TABS.filter((tab) => permissions.includes(tab.permission));
}
