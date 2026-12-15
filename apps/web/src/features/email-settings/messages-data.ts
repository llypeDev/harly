import "server-only";

import { and, count, eq, inArray } from "drizzle-orm";

import {
  db,
  emailTemplateVariants,
  emailTemplates,
  memberSenderIdentity,
  workspaceSettings,
} from "@harly/db";

import { SYSTEM_TEMPLATE_TYPES } from "@/features/email-templates/shared";
import { can, requirePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceEmailSender } from "@/lib/email";
import { getPortalAuthMethods } from "@/lib/portal-auth-methods";

export type AutomaticMessageType = (typeof SYSTEM_TEMPLATE_TYPES)[number];

export type MessageTemplateOption = {
  id: string;
  name: string;
  isActive: boolean;
  /** Languages with their own version; everyone else receives the template itself. */
  languages: string[];
};

export type EmailMessagesOverview = {
  /** The four messages a workspace template can replace, with that type's templates. */
  automatic: Array<{ type: AutomaticMessageType; templates: MessageTemplateOption[] }>;
  /** Whether Harly can send email at all (workspace provider or the server default). */
  sendingReady: boolean;
  /** `showApplicationStatus` off stops stage-update emails (see the outbox processor). */
  portal: { showApplicationStatus: boolean; magicLink: boolean };
  signature: { reminderCadenceDays: number; maxReminders: number; otpEnabled: boolean };
  offers: { channel: "email" | "esign"; requireApproval: boolean };
  hideHarlyBranding: boolean;
  senderIdentities: number;
  outlook: { enabled: boolean; events: number };
  /** Which related settings screens the viewer may open (a link is shown only then). */
  links: {
    sending: boolean;
    delivery: boolean;
    portal: boolean;
    signature: boolean;
    offers: boolean;
    members: boolean;
    company: boolean;
    careerPage: boolean;
    outlook: boolean;
  };
};

/**
 * Everything the Messages tab of Settings → Email & messages shows: which
 * template replaces each automatic email, and the current value of every
 * setting elsewhere that changes what candidates and the team receive.
 * Requires `templates:manage`, like the templates themselves.
 */
export async function getEmailMessagesOverview(): Promise<EmailMessagesOverview> {
  const context = await requirePermission("templates:manage");
  const workspaceId = context.organization.id;

  const [templates, variants, [settings], [identities], sender, portalMethods, links] =
    await Promise.all([
      db
        .select({
          id: emailTemplates.id,
          name: emailTemplates.name,
          type: emailTemplates.type,
          isActive: emailTemplates.isActive,
        })
        .from(emailTemplates)
        .where(
          and(
            eq(emailTemplates.workspaceId, workspaceId),
            inArray(emailTemplates.type, [...SYSTEM_TEMPLATE_TYPES]),
          ),
        )
        .orderBy(emailTemplates.name),
      db
        .select({
          templateId: emailTemplateVariants.templateId,
          locale: emailTemplateVariants.locale,
        })
        .from(emailTemplateVariants)
        .where(eq(emailTemplateVariants.workspaceId, workspaceId))
        .orderBy(emailTemplateVariants.locale),
      db
        .select({
          portalShowApplicationStatus: workspaceSettings.portalShowApplicationStatus,
          signatureReminderCadenceDays: workspaceSettings.signatureReminderCadenceDays,
          signatureMaxReminders: workspaceSettings.signatureMaxReminders,
          signatureOtpEnabled: workspaceSettings.signatureOtpEnabled,
          offerSignatureChannel: workspaceSettings.offerSignatureChannel,
          offersRequireApproval: workspaceSettings.offersRequireApproval,
          hideHarlyBranding: workspaceSettings.hideHarlyBranding,
          outlookEnabled: workspaceSettings.outlookEnabled,
          outlookEvents: workspaceSettings.outlookEvents,
        })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.organizationId, workspaceId))
        .limit(1),
      db
        .select({ total: count() })
        .from(memberSenderIdentity)
        .where(eq(memberSenderIdentity.organizationId, workspaceId)),
      getWorkspaceEmailSender(workspaceId).catch(() => null),
      getPortalAuthMethods(workspaceId).catch(() => null),
      resolveLinks(),
    ]);

  const languages = new Map<string, string[]>();
  for (const variant of variants) {
    languages.set(variant.templateId, [...(languages.get(variant.templateId) ?? []), variant.locale]);
  }

  return {
    automatic: SYSTEM_TEMPLATE_TYPES.map((type) => ({
      type,
      templates: templates
        .filter((template) => template.type === type)
        .map((template) => ({
          id: template.id,
          name: template.name,
          isActive: template.isActive,
          languages: languages.get(template.id) ?? [],
        })),
    })),
    sendingReady: Boolean(sender),
    portal: {
      showApplicationStatus: settings?.portalShowApplicationStatus ?? true,
      magicLink: Boolean(portalMethods?.magicLink),
    },
    signature: {
      reminderCadenceDays: settings?.signatureReminderCadenceDays ?? 3,
      maxReminders: settings?.signatureMaxReminders ?? 3,
      otpEnabled: settings?.signatureOtpEnabled ?? false,
    },
    offers: {
      channel: settings?.offerSignatureChannel === "esign" ? "esign" : "email",
      requireApproval: settings?.offersRequireApproval ?? false,
    },
    hideHarlyBranding: settings?.hideHarlyBranding ?? false,
    senderIdentities: Number(identities?.total ?? 0),
    outlook: {
      enabled: settings?.outlookEnabled ?? false,
      events: Array.isArray(settings?.outlookEvents) ? settings.outlookEvents.length : 0,
    },
    links,
  };
}

async function resolveLinks(): Promise<EmailMessagesOverview["links"]> {
  const [settingsEdit, integrations, members] = await Promise.all([
    can("settings:edit"),
    can("integrations:manage"),
    can("members:read"),
  ]);
  return {
    sending: settingsEdit,
    delivery: settingsEdit,
    portal: settingsEdit,
    signature: settingsEdit,
    offers: integrations,
    members,
    company: settingsEdit,
    careerPage: settingsEdit,
    outlook: integrations,
  };
}
