"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { db, workspaceSettings } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";

export type JobFeedSettingsResult = { ok: boolean; error?: string };

type Translate = (key: string) => string;

function settingsSchema(t: Translate) {
  return z.object({
    enabled: z.boolean(),
    contactEmail: z
      .string()
      .trim()
      .max(320)
      .transform((value) => value.toLowerCase())
      .refine((value) => value === "" || z.string().email().safeParse(value).success, t("invalidEmail")),
    linkedinCompanyId: z
      .string()
      .trim()
      .max(20)
      .refine((value) => value === "" || /^\d+$/.test(value), t("invalidLinkedinCompanyId")),
  });
}

/**
 * Turn the public XML job feeds on or off and set what they carry: the
 * contact email (Indeed `email`, LinkedIn `posterEmail`) and the LinkedIn
 * company id. Feeds only ever list open, published jobs.
 */
export async function saveJobFeedSettingsAction(input: {
  enabled: boolean;
  contactEmail: string;
  linkedinCompanyId: string;
}): Promise<JobFeedSettingsResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");
  const t = await getTranslations("server.jobFeeds.actions");
  const parsed = settingsSchema(t).safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? t("invalidInput") };
  }

  const set = {
    jobFeedsEnabled: parsed.data.enabled,
    jobFeedContactEmail: parsed.data.contactEmail || null,
    jobFeedLinkedinCompanyId: parsed.data.linkedinCompanyId || null,
    updatedAt: new Date(),
  };
  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, ...set })
    .onConflictDoUpdate({ target: workspaceSettings.organizationId, set });

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "integrations.job_feeds_updated",
    resourceType: "workspace",
    resourceId: context.organization.id,
    metadata: {
      enabled: parsed.data.enabled,
      hasContactEmail: Boolean(set.jobFeedContactEmail),
      hasLinkedinCompanyId: Boolean(set.jobFeedLinkedinCompanyId),
    },
  });

  revalidatePath("/settings/integrations");
  revalidatePath("/settings/integrations/job-feeds");
  return { ok: true };
}
