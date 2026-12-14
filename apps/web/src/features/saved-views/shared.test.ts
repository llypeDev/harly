import { describe, expect, it } from "vitest";

import {
  normalizeViewName,
  SAVED_VIEW_PERMISSIONS,
  sanitizeViewQuery,
  savedViewHref,
} from "./shared";

describe("saved view query", () => {
  it("keeps only the filters of the surface, in a canonical order", () => {
    expect(
      sanitizeViewQuery("candidates", "?page=3&stage=Interview&application=abc&q=ada&mine=1&view=trash"),
    ).toBe("q=ada&stage=Interview&mine=1");
    expect(
      sanitizeViewQuery("pipeline", "job=j1&view=board&hideEmpty=1&page=2&stalled=1&dept=x"),
    ).toBe("job=j1&view=board&hideEmpty=1&stalled=1");
  });

  it("keeps a report's period and source sort", () => {
    expect(sanitizeViewQuery("reports", "?sources=conversion&range=365&tab=x")).toBe(
      "range=365&sources=conversion",
    );
  });

  it("keeps a task queue's assignee, priority, statuses and due state", () => {
    expect(
      sanitizeViewQuery("tasks", "?task=t1&new=1&due=overdue,today&owner=me&status=pending,in_progress&priority=urgent"),
    ).toBe("owner=me&priority=urgent&status=pending%2Cin_progress&due=overdue%2Ctoday");
  });

  it("drops empty values and caps long ones", () => {
    expect(sanitizeViewQuery("candidates", "q=&tag=%20")).toBe("");
    expect(sanitizeViewQuery("candidates", `q=${"a".repeat(300)}`)).toBe(`q=${"a".repeat(100)}`);
  });

  it("normalises names and builds links", () => {
    expect(normalizeViewName("  My   hot \n leads ")).toBe("My hot leads");
    expect(savedViewHref("candidates", "")).toBe("/dashboard/candidates");
    expect(savedViewHref("pipeline", "job=j1")).toBe("/dashboard/pipeline?job=j1");
    expect(savedViewHref("reports", "range=90")).toBe("/dashboard/reports?range=90");
    expect(savedViewHref("tasks", "owner=me")).toBe("/dashboard/tasks?owner=me");
  });

  it("asks for each screen's own page permission", () => {
    expect(SAVED_VIEW_PERMISSIONS).toEqual({
      candidates: "candidates:view",
      pipeline: "candidates:view",
      reports: "reports:read",
      tasks: "tasks:read",
    });
  });
});
