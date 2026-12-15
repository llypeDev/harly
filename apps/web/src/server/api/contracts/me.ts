import { z } from "zod";
import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

export const getMeContract = defineContract({
  method: "GET",
  path: "/api/v1/me",
  operationId: "getMe",
  summary: "Get current API key context",
  tags: ["Auth"],
  auth: { scopes: [] },
  access: { records: "none" },
  responses: {
    200: successEnvelopeSchema(
      z.object({
        workspaceId: z.string().uuid(),
        keyId: z.string().uuid(),
        type: z.enum(["publishable", "secret"]),
        environment: z.enum(["live", "test"]),
        scopes: z.array(z.string()),
      }),
    ),
    401: errorEnvelopeSchema,
  },
});

const briefSuggestionSchema = z.union([
  z.object({ action: z.string(), url: z.string() }),
  z.object({ action: z.string(), input: z.record(z.string(), z.string().nullable()) }),
]);

export const getMyBriefContract = defineContract({
  method: "GET",
  path: "/api/v1/me/brief",
  operationId: "getMyBrief",
  summary: "Get the key creator's proactive brief",
  description:
    "The proactive brief Harly shows its creator on Home: stalled candidates, missing feedback and follow-ups, built from records the creator can open. Each part is included only when the key holds the scope that reads it (candidates:read, interviews:read, interviews:write, tasks:read, offers:read); candidate conversations are not included. Suggestions are described, never run: use the matching endpoint to act. Returns { enabled: false } when an admin turned proactive briefs off.",
  tags: ["Auth"],
  auth: { scopes: ["candidates:read"], keyTypes: ["secret"] },
  access: { records: "scoped" },
  responses: {
    200: successEnvelopeSchema(
      z.union([
        z.object({ enabled: z.literal(false) }),
        z.object({
          enabled: z.literal(true),
          day: z.string(),
          totalItems: z.number().int(),
          summary: z.string().nullable(),
          sections: z.array(
            z.object({
              section: z.enum(["stalled", "feedback", "followUps"]),
              title: z.string(),
              total: z.number().int(),
              url: z.string(),
              items: z.array(
                z.object({
                  key: z.string(),
                  kind: z.string(),
                  text: z.string(),
                  context: z.string().nullable(),
                  values: z.record(z.string(), z.union([z.string(), z.number()])),
                  url: z.string(),
                  suggestion: briefSuggestionSchema.nullable(),
                }),
              ),
            }),
          ),
          url: z.string(),
        }),
      ]),
    ),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const meContracts = [getMeContract, getMyBriefContract] as const;
