import { z } from "zod";
import { defineContract } from "./core";
import { errorEnvelopeSchema, successEnvelopeSchema } from "./types";

const customFieldDefinitionSchema = z.object({
  id: z.string().uuid(),
  /** candidate or job. */
  entity: z.enum(["candidate", "job"]),
  /** Stable identifier used in `customFields` on candidates and jobs. */
  key: z.string(),
  label: z.string(),
  /** text, long_text, number, date (YYYY-MM-DD), select, multi_select, checkbox or url. */
  type: z.enum(["text", "long_text", "number", "date", "select", "multi_select", "checkbox", "url"]),
  /** Choices of select and multi_select fields; values store the option id. */
  options: z.array(z.object({ id: z.string(), label: z.string() })),
  required: z.boolean(),
  helpText: z.string().nullable(),
  /** Jobs only: shown on the career page and to publishable keys. */
  isPublic: z.boolean(),
  /** Archived fields keep their values, which are read-only. */
  archived: z.boolean(),
});

export const listCustomFieldsContract = defineContract({
  method: "GET",
  path: "/api/v1/custom-fields",
  operationId: "listCustomFields",
  summary: "List custom field definitions",
  description:
    "The workspace's custom fields on candidates and jobs, in their configured order. Candidate fields are returned when the key holds candidates:read, job fields when it holds jobs:read. Write values through `customFields` on the candidate and job endpoints.",
  tags: ["Custom fields"],
  auth: { scopes: [], keyTypes: ["secret"] },
  access: { records: "none" },
  responses: {
    200: successEnvelopeSchema(z.array(customFieldDefinitionSchema)),
    401: errorEnvelopeSchema,
    403: errorEnvelopeSchema,
  },
});

export const customFieldsContracts = [listCustomFieldsContract] as const;
