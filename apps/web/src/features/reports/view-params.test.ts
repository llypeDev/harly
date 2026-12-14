import { describe, expect, it } from "vitest";

import { parseSourceSort, withReportParam } from "./view-params";

describe("report URL state", () => {
  it("reads the source sort, falling back to applications", () => {
    expect(parseSourceSort("hires")).toBe("hires");
    expect(parseSourceSort("conversion")).toBe("conversion");
    expect(parseSourceSort(null)).toBe("candidates");
    expect(parseSourceSort("rank")).toBe("candidates");
  });

  it("writes one param and keeps the others", () => {
    expect(withReportParam("?sources=hires", "range", "90")).toBe("sources=hires&range=90");
    expect(withReportParam("range=365", "sources", "conversion")).toBe("range=365&sources=conversion");
    expect(withReportParam("range=365&sources=hires", "sources", "candidates")).toBe("range=365");
    expect(withReportParam("", "sources", "candidates")).toBe("");
  });
});
