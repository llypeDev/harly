"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ListTodo } from "lucide-react";

import { Card } from "@/components/ui/card";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/notification-island/toast";

import { saveProactiveBriefsEnabledAction } from "./actions";

/** Workspace switch for proactive briefs on Home and in the daily brief email (Settings → AI). */
export function ProactiveBriefsSettingsCard({
  enabled,
  aiConfigured,
  canEdit,
}: {
  enabled: boolean;
  aiConfigured: boolean;
  canEdit: boolean;
}) {
  const t = useTranslations("features.briefs.settings");
  const router = useRouter();
  const [pending, startToggle] = useTransition();
  const [optimistic, setOptimistic] = useState(enabled);

  function toggle(next: boolean) {
    setOptimistic(next);
    startToggle(async () => {
      try {
        const result = await saveProactiveBriefsEnabledAction(next);
        if (!result.ok) {
          setOptimistic(!next);
          toast.error(t("updateFailed"));
          return;
        }
        toast.success(next ? t("enabled") : t("disabled"));
        router.refresh();
      } catch {
        setOptimistic(!next);
        toast.error(t("updateFailed"));
      }
    });
  }

  return (
    <Card className="gap-0 p-0">
      <SettingRow
        icon={<ListTodo />}
        htmlFor="proactive-briefs-toggle"
        descriptionId="proactive-briefs-toggle-desc"
        align="start"
        title={t("title")}
        description={`${t("description")} ${aiConfigured ? t("aiOn") : t("aiOff")}`}
        control={
          <Switch
            id="proactive-briefs-toggle"
            aria-describedby="proactive-briefs-toggle-desc"
            checked={optimistic}
            onCheckedChange={toggle}
            disabled={pending || !canEdit}
          />
        }
      />
    </Card>
  );
}
