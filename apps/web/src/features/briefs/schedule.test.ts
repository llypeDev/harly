import { describe, expect, it } from "vitest";

import { briefDayKey, briefDigestDue, resolveBriefTimeZone } from "./schedule";

describe("resolveBriefTimeZone", () => {
  it("takes the first valid zone, else UTC", () => {
    expect(resolveBriefTimeZone(null, "America/Sao_Paulo")).toBe("America/Sao_Paulo");
    expect(resolveBriefTimeZone("Not/AZone", "Europe/Paris")).toBe("Europe/Paris");
    expect(resolveBriefTimeZone(undefined, "")).toBe("UTC");
  });
});

describe("briefDigestDue", () => {
  it("is due in the member's morning, once per local day", () => {
    // 11:30 UTC is 08:30 in São Paulo.
    const now = new Date("2026-12-15T11:30:00.000Z");
    expect(briefDigestDue({ now, timeZone: "America/Sao_Paulo", lastSentOn: null })).toEqual({
      due: true,
      dayKey: "2026-12-15",
    });
    expect(briefDigestDue({ now, timeZone: "America/Sao_Paulo", lastSentOn: "2026-12-15" }).due).toBe(false);
    expect(briefDigestDue({ now, timeZone: "America/Sao_Paulo", lastSentOn: "2026-12-14" }).due).toBe(true);
  });

  it("is not due outside the morning window", () => {
    // 11:30 UTC is 12:30 in Paris, after the window.
    const now = new Date("2026-12-15T11:30:00.000Z");
    expect(briefDigestDue({ now, timeZone: "Europe/Paris", lastSentOn: null }).due).toBe(false);
    // 06:00 UTC is 07:00 in Paris, before it.
    expect(briefDigestDue({ now: new Date("2026-12-15T06:00:00.000Z"), timeZone: "Europe/Paris", lastSentOn: null }).due).toBe(false);
  });

  it("uses the member's local day", () => {
    // 02:00 UTC on the 16th is still the 15th in São Paulo.
    expect(briefDayKey(new Date("2026-12-16T02:00:00.000Z"), "America/Sao_Paulo")).toBe("2026-12-15");
  });
});
