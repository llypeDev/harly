"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { setActiveEmailTemplate } from "@/features/email-templates/actions";
import { toast } from "@/lib/notification-island/toast";

import type { MessageTemplateOption } from "./messages-data";

const BUILT_IN = "built-in";

/**
 * Chooses which template replaces one automatic email, or goes back to Harly's
 * built-in text. Uses the same action (and `templates:manage` check) as the
 * star on the Templates tab.
 */
export function ActiveTemplatePicker({
  messageTitle,
  templates,
}: {
  messageTitle: string;
  templates: MessageTemplateOption[];
}) {
  const t = useTranslations("features.emailSettings.messages");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const active = templates.find((template) => template.isActive) ?? null;

  function choose(value: string) {
    if (value === (active?.id ?? BUILT_IN)) return;
    startTransition(async () => {
      const result =
        value === BUILT_IN
          ? await setActiveEmailTemplate({ templateId: active!.id, active: false })
          : await setActiveEmailTemplate({ templateId: value, active: true });
      if (!result.success) {
        toast.error(result.error ?? t("updateFailed"));
        return;
      }
      const chosen = templates.find((template) => template.id === value);
      toast.success(chosen ? t("activated", { template: chosen.name }) : t("reverted"));
      router.refresh();
    });
  }

  return (
    <Select value={active?.id ?? BUILT_IN} onValueChange={choose} disabled={pending}>
      <SelectTrigger
        aria-label={t("pickerLabel", { message: messageTitle })}
        className="w-full sm:w-64"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={BUILT_IN}>{t("builtIn")}</SelectItem>
        {templates.length > 0 ? <SelectSeparator /> : null}
        {templates.map((template) => (
          <SelectItem key={template.id} value={template.id}>
            {template.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
