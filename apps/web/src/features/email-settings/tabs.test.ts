import { describe, expect, it } from "vitest";

import { SETTINGS_SECTION_PERMISSION } from "@/features/workspaces/permissions";

import { EMAIL_SETTINGS_TABS, visibleEmailSettingsTabs } from "./tabs";

describe("Email & messages tabs", () => {
  it("guard each sub-page with the permission the settings map declares", () => {
    for (const tab of EMAIL_SETTINGS_TABS) {
      if (tab.href === "/settings/email") continue;
      expect(SETTINGS_SECTION_PERMISSION[tab.href], tab.href).toBe(tab.permission);
    }
  });

  it("opens the section to everyone who can see one of its tabs", () => {
    const tabPermissions = [...new Set(EMAIL_SETTINGS_TABS.map((tab) => tab.permission))].sort();
    expect([...(SETTINGS_SECTION_PERMISSION["/settings/email"] as string[])].sort()).toEqual(tabPermissions);
  });

  it("shows template managers only Messages and Templates", () => {
    expect(visibleEmailSettingsTabs(["templates:manage"]).map((tab) => tab.key)).toEqual([
      "messages",
      "templates",
    ]);
  });

  it("shows settings editors without template rights the connection and delivery tabs", () => {
    expect(visibleEmailSettingsTabs(["settings:edit"]).map((tab) => tab.key)).toEqual([
      "sending",
      "delivery",
    ]);
  });
});
