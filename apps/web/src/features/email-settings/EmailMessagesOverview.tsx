import type { Route } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { MailCheckIcon, MailIcon, SlidersHorizontalIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { SectionHeader } from "@/features/workspaces/settings-ui";

import { ActiveTemplatePicker } from "./ActiveTemplatePicker";
import type { EmailMessagesOverview as Overview } from "./messages-data";

function SettingLink({ href, label }: { href: string; label: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      <Link href={href as Route}>{label}</Link>
    </Button>
  );
}

/**
 * Settings → Email & messages → Messages: every email Harly sends, which ones
 * a workspace template replaces, and the settings elsewhere that decide
 * whether they go out.
 */
export async function EmailMessagesOverview({ overview }: { overview: Overview }) {
  const t = await getTranslations("features.emailSettings.messages");
  const locale = await getLocale();
  const languageNames = new Intl.DisplayNames([locale], { type: "language" });
  const languageList = (codes: string[]) =>
    new Intl.ListFormat(locale, { type: "conjunction" }).format(
      codes.map((code) => languageNames.of(code) ?? code),
    );
  const { links } = overview;
  const open = t("open");

  return (
    <div className="space-y-6">
      {!overview.sendingReady ? (
        <Callout tone="warning">
          <span>{t("sendingOff")}</span>{" "}
          {links.sending ? (
            <Link href={"/settings/email" as Route} className="font-semibold underline underline-offset-4">
              {t("setUpSending")}
            </Link>
          ) : null}
        </Callout>
      ) : null}

      <Card className="gap-0 overflow-hidden p-0">
        <div className="p-6">
          <SectionHeader icon={MailIcon} title={t("automaticTitle")} description={t("automaticDescription")} />
        </div>
        <SettingRows className="border-t border-hairline">
          {overview.automatic.map(({ type, templates }) => {
            const active = templates.find((template) => template.isActive) ?? null;
            const title = t(`types.${type}.title`);
            return (
              <SettingRow
                key={type}
                align="start"
                title={title}
                description={t(`types.${type}.trigger`)}
                control={
                  <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-end">
                    <ActiveTemplatePicker messageTitle={title} templates={templates} />
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] font-medium">
                      {active ? (
                        <Link
                          href={`/dashboard/templates/${active.id}` as Route}
                          className="text-near-ink underline underline-offset-4"
                        >
                          {t("edit")}
                        </Link>
                      ) : null}
                      <Link
                        href={`/dashboard/templates/new?type=${type}` as Route}
                        className="text-soft-ink underline underline-offset-4 hover:text-near-ink"
                      >
                        {t("createTemplate")}
                      </Link>
                    </div>
                  </div>
                }
              >
                <p className="text-[12.5px] leading-snug text-soft-ink">{t(`types.${type}.condition`)}</p>
                {active && active.languages.length > 0 ? (
                  <p className="text-[12.5px] leading-snug text-soft-ink">
                    {t("alsoIn", { languages: languageList(active.languages) })}
                  </p>
                ) : null}
              </SettingRow>
            );
          })}
        </SettingRows>
      </Card>

      <Card className="gap-0 overflow-hidden p-0">
        <div className="p-6">
          <SectionHeader icon={MailCheckIcon} title={t("builtInTitle")} description={t("builtInDescription")} />
        </div>
        <SettingRows className="border-t border-hairline">
          <SettingRow title={t("rows.applicationReceived.title")} description={t("rows.applicationReceived.detail")} />
          <SettingRow title={t("rows.interviewChanges.title")} description={t("rows.interviewChanges.detail")} />
          <SettingRow title={t("rows.interviewReminder.title")} description={t("rows.interviewReminder.detail")} />
          <SettingRow
            title={t("rows.offerReminders.title")}
            description={
              overview.signature.reminderCadenceDays > 0 && overview.signature.maxReminders > 0
                ? t("rows.offerReminders.detail", {
                    days: overview.signature.reminderCadenceDays,
                    max: overview.signature.maxReminders,
                  })
                : t("rows.offerReminders.detailOff")
            }
            control={links.signature ? <SettingLink href="/settings/signature" label={open} /> : undefined}
          />
          <SettingRow
            title={t("rows.signingCodes.title")}
            description={overview.signature.otpEnabled ? t("rows.signingCodes.detailOn") : t("rows.signingCodes.detailOff")}
            control={links.signature ? <SettingLink href="/settings/signature" label={open} /> : undefined}
          />
          <SettingRow
            title={t("rows.portalLinks.title")}
            description={overview.portal.magicLink ? t("rows.portalLinks.detailOn") : t("rows.portalLinks.detailOff")}
            control={links.portal ? <SettingLink href="/settings/portal" label={open} /> : undefined}
          />
          <SettingRow title={t("rows.privacy.title")} description={t("rows.privacy.detail")} />
          <SettingRow title={t("rows.briefDigest.title")} description={t("rows.briefDigest.detail")} />
          <SettingRow
            title={t("rows.unsubscribe.title")}
            description={t("rows.unsubscribe.detail")}
            control={links.delivery ? <SettingLink href="/settings/email/delivery" label={open} /> : undefined}
          />
        </SettingRows>
      </Card>

      <Card className="gap-0 overflow-hidden p-0">
        <div className="p-6">
          <SectionHeader icon={SlidersHorizontalIcon} title={t("relatedTitle")} description={t("relatedDescription")} />
        </div>
        <SettingRows className="border-t border-hairline">
          <SettingRow
            title={t("related.portalStatus.title")}
            description={
              overview.portal.showApplicationStatus
                ? t("related.portalStatus.on")
                : t("related.portalStatus.off")
            }
            control={links.portal ? <SettingLink href="/settings/portal" label={open} /> : undefined}
          />
          <SettingRow
            title={t("related.stageEmails.title")}
            description={t("related.stageEmails.value")}
          />
          <SettingRow
            title={t("related.offerDelivery.title")}
            description={[
              overview.offers.channel === "esign" ? t("related.offerDelivery.esign") : t("related.offerDelivery.email"),
              overview.offers.requireApproval ? t("related.offerDelivery.approval") : null,
            ]
              .filter(Boolean)
              .join(" ")}
            control={
              links.offers ? <SettingLink href="/settings/integrations/harly-sign" label={open} /> : undefined
            }
          />
          <SettingRow
            title={t("related.senderNames.title")}
            description={t("related.senderNames.value", { count: overview.senderIdentities })}
            control={links.members ? <SettingLink href="/settings/members" label={open} /> : undefined}
          />
          <SettingRow
            title={t("related.branding.title")}
            description={overview.hideHarlyBranding ? t("related.branding.hidden") : t("related.branding.shown")}
            control={links.company ? <SettingLink href="/settings" label={open} /> : undefined}
          />
          <SettingRow
            title={t("related.socials.title")}
            description={t("related.socials.value")}
            control={links.careerPage ? <SettingLink href="/dashboard/career-page" label={open} /> : undefined}
          />
          <SettingRow
            title={t("related.outlook.title")}
            description={
              overview.outlook.enabled && overview.outlook.events > 0
                ? t("related.outlook.on", { count: overview.outlook.events })
                : t("related.outlook.off")
            }
            control={
              links.outlook ? <SettingLink href="/settings/integrations/outlook" label={open} /> : undefined
            }
          />
        </SettingRows>
      </Card>
    </div>
  );
}
