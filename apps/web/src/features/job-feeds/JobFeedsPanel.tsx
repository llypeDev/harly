"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { CopyIcon, RssIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { IntegrationHeader } from "@/features/workspaces/IntegrationDetailShell";
import { toast } from "@/lib/notification-island/toast";
import { copyText } from "@/lib/utils";

import { saveJobFeedSettingsAction } from "./actions";
import type { JobFeedExclusion, JobFeedFormat } from "./build";

export type JobFeedsPanelSummary = {
  format: JobFeedFormat;
  url: string;
  included: number;
  excluded: { id: string; title: string; reason: JobFeedExclusion }[];
};

type Settings = {
  enabled: boolean;
  contactEmail: string | null;
  linkedinCompanyId: string | null;
};

function FeedLogo({ className }: { className?: string }) {
  return <RssIcon className={className} />;
}

const EXCLUSION_KEY: Record<JobFeedExclusion, string> = {
  optedOut: "reasonOptedOut",
  descriptionTooShort: "reasonDescriptionTooShort",
  missingLocation: "reasonMissingLocation",
};

export function JobFeedsPanel({
  settings,
  feeds,
  exampleSourceUrl,
  openJobs,
  canEdit,
  description,
}: {
  settings: Settings;
  feeds: JobFeedsPanelSummary[];
  exampleSourceUrl: string;
  openJobs: number;
  canEdit: boolean;
  description: string;
}) {
  const t = useTranslations("features.jobFeeds.panel");
  const router = useRouter();
  const [contactEmail, setContactEmail] = useState(settings.contactEmail ?? "");
  const [linkedinCompanyId, setLinkedinCompanyId] = useState(settings.linkedinCompanyId ?? "");
  const [pending, startTransition] = useTransition();

  function save(enabled: boolean) {
    startTransition(async () => {
      const result = await saveJobFeedSettingsAction({ enabled, contactEmail, linkedinCompanyId });
      if (!result.ok) {
        toast.error(result.error ?? t("saveFailed"));
        return;
      }
      toast.success(enabled === settings.enabled ? t("saved") : enabled ? t("turnedOn") : t("turnedOff"));
      router.refresh();
    });
  }

  async function copy(value: string) {
    await copyText(value);
    toast.success(t("copied"));
  }

  return (
    <div className="space-y-6">
      <IntegrationHeader
        logo={FeedLogo}
        logoClassName="size-7"
        name={t("name")}
        description={description}
        statusLabel={settings.enabled ? t("statusOn") : t("statusOff")}
        statusTone={settings.enabled ? "success" : "neutral"}
        action={
          canEdit ? (
            <label className="flex h-9 items-center gap-2 rounded-[var(--radius-btn)] border border-mist-border bg-pure-snow px-3 text-sm">
              <Switch
                checked={settings.enabled}
                disabled={pending}
                onCheckedChange={(next) => save(next)}
                aria-label={t("enableSwitchLabel")}
              />
              <span className="text-muted-foreground">{settings.enabled ? t("on") : t("off")}</span>
            </label>
          ) : null
        }
      />

      {!settings.enabled ? (
        <p className="rounded-lg border border-hairline bg-card-inset px-4 py-3 text-sm text-soft-ink">
          {t("offNotice")}
        </p>
      ) : null}

      <Card className="divide-y divide-hairline overflow-hidden p-0">
        {feeds.map((feed) => (
          <div key={feed.format} className="space-y-2 px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-near-ink">
                  {feed.format === "linkedin" ? t("linkedinTitle") : t("indeedTitle")}
                </p>
                <p className="text-sm text-soft-ink">
                  {feed.format === "linkedin" ? t("linkedinHint") : t("indeedHint")}
                </p>
              </div>
              <span className="text-sm text-soft-ink">
                {t("jobsIncluded", { included: feed.included, total: openJobs })}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md border border-hairline bg-card-inset px-3 py-2 font-mono text-xs">
                {feed.url}
              </code>
              <Button type="button" variant="outline" size="sm" onClick={() => void copy(feed.url)} aria-label={t("copyUrl")}>
                <CopyIcon className="size-4" />
                {t("copy")}
              </Button>
            </div>
            {feed.format === "indeed" ? (
              <p className="text-xs text-soft-ink">
                {t("sourceHint")}{" "}
                <code className="break-all font-mono">{exampleSourceUrl}</code>
              </p>
            ) : null}
            {feed.excluded.length > 0 ? (
              <div className="pt-1">
                <p className="text-xs font-medium text-soft-ink">
                  {t("leftOut", { count: feed.excluded.length })}
                </p>
                <ul className="mt-1 space-y-0.5 text-xs text-soft-ink">
                  {feed.excluded.map((job) => (
                    <li key={job.id}>
                      <Link
                        href={`/dashboard/jobs/${job.id}/edit` as Route}
                        className="font-medium text-near-ink underline-offset-2 hover:underline"
                      >
                        {job.title}
                      </Link>{" "}
                      · {t(EXCLUSION_KEY[job.reason])}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ))}
      </Card>

      {canEdit ? (
        <Card className="p-6">
          <div className="mb-5 space-y-0.5">
            <h2 className="font-display text-base font-semibold tracking-tight">{t("settingsTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("settingsIntro")}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="job-feed-contact-email">{t("contactEmail")}</Label>
              <Input
                id="job-feed-contact-email"
                type="email"
                value={contactEmail}
                onChange={(event) => setContactEmail(event.target.value)}
                placeholder={t("contactEmailPlaceholder")}
                autoComplete="off"
              />
              <p className="text-xs text-soft-ink">{t("contactEmailHint")}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="job-feed-linkedin-company">{t("linkedinCompanyId")}</Label>
              <Input
                id="job-feed-linkedin-company"
                inputMode="numeric"
                value={linkedinCompanyId}
                onChange={(event) => setLinkedinCompanyId(event.target.value)}
                placeholder="1234567"
                autoComplete="off"
              />
              <p className="text-xs text-soft-ink">{t("linkedinCompanyIdHint")}</p>
            </div>
          </div>
          <div className="mt-5 flex justify-end">
            <Button type="button" onClick={() => save(settings.enabled)} disabled={pending}>
              {t("save")}
            </Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
