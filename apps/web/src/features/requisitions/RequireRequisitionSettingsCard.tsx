"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ClipboardCheck } from "lucide-react";

import { Card } from "@/components/ui/card";
import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/notification-island/toast";

import { saveRequireRequisitionAction } from "./actions";

/** Workspace switch: a job is first published only from an approved requisition. */
export function RequireRequisitionSettingsCard({ enabled }: { enabled: boolean }) {
  const t = useTranslations("features.requisitions.settings");
  const router = useRouter();
  const [pending, startToggle] = useTransition();
  const [optimistic, setOptimistic] = useState(enabled);

  function toggle(next: boolean) {
    setOptimistic(next);
    startToggle(async () => {
      try {
        const result = await saveRequireRequisitionAction(next);
        if (!result.ok) {
          setOptimistic(!next);
          toast.error(result.error ?? t("updateFailed"));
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
        icon={<ClipboardCheck />}
        htmlFor="require-requisition-toggle"
        descriptionId="require-requisition-toggle-desc"
        align="start"
        title={t("title")}
        description={t("description")}
        control={
          <Switch
            id="require-requisition-toggle"
            aria-describedby="require-requisition-toggle-desc"
            checked={optimistic}
            onCheckedChange={toggle}
            disabled={pending}
          />
        }
      />
    </Card>
  );
}
