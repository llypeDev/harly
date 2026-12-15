"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/notification-island/toast";

import { setBriefDigestAction } from "./actions";

/** Account preference: the daily brief email (off by default). */
export function BriefDigestPreference({
  initialValue,
  available,
  demoLocked = false,
}: {
  initialValue: boolean;
  /** False when an admin turned proactive briefs off for the workspace. */
  available: boolean;
  demoLocked?: boolean;
}) {
  const t = useTranslations("features.briefs.digestPreference");
  const [enabled, setEnabled] = useState(initialValue);
  const [pending, startTransition] = useTransition();

  function toggle(next: boolean) {
    setEnabled(next);
    startTransition(async () => {
      try {
        const result = await setBriefDigestAction(next);
        if (!result.ok) {
          setEnabled(!next);
          toast.error(t("saveError"));
          return;
        }
        toast.success(next ? t("enabled") : t("disabled"));
      } catch {
        setEnabled(!next);
        toast.error(t("saveError"));
      }
    });
  }

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-b bg-muted/20 px-6 pt-4 pb-3.5">
        <CardTitle className="text-base">{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex items-center justify-between gap-4 px-6 py-5">
        <label htmlFor="brief-digest-toggle" className="text-sm font-medium">
          {available ? t("label") : t("unavailable")}
        </label>
        <Switch
          id="brief-digest-toggle"
          checked={enabled && available}
          onCheckedChange={toggle}
          disabled={pending || demoLocked || !available}
        />
      </CardContent>
    </Card>
  );
}
