"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Sparkles, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { OfferExtendDialog } from "@/features/offers/OfferDialogs";
import { confirmAgentWriteAction, prepareAgentWriteAction } from "@/lib/ai/agent/write-actions";
import { toast } from "@/lib/notification-island/toast";

import { dismissBriefItemAction, loadBriefSummaryAction } from "./actions";
import { briefActionLabel, briefItemContext, briefItemText, briefSectionTitle } from "./copy";
import type { Brief, BriefItem, BriefSummary } from "./types";

type ConfirmTarget = { item: BriefItem; tool: string; input: Record<string, unknown> };

function newActionId(): string {
  return `brief-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`}`;
}

/**
 * The brief inside "For you today": a summary line, then the items by
 * section, each with at most one suggestion. A suggestion that writes opens a
 * confirmation first and runs through the same checked path as the
 * assistant's actions; nothing is written before the member confirms.
 */
export function BriefList({
  brief,
  initialSummary,
  aiAvailable,
}: {
  brief: Brief;
  initialSummary: BriefSummary | null;
  aiAvailable: boolean;
}) {
  const t = useTranslations("features.briefs");
  const router = useRouter();
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [summary, setSummary] = useState<BriefSummary | null>(initialSummary);
  const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
  const [extend, setExtend] = useState<BriefItem | null>(null);

  useEffect(() => {
    if (initialSummary || !aiAvailable || brief.totalItems === 0) return;
    let cancelled = false;
    void loadBriefSummaryAction()
      .then((result) => {
        if (!cancelled && result.summary && result.factsHash === brief.factsHash) setSummary(result.summary);
      })
      .catch(() => {
        // The rule-based line stays.
      });
    return () => {
      cancelled = true;
    };
  }, [aiAvailable, brief.factsHash, brief.totalItems, initialSummary]);

  const fallback = useMemo(() => {
    const parts = brief.sections.map((section) => t(`summary.${section.section}`, { count: section.total }));
    return t("summary.template", { parts: parts.join(", ") });
  }, [brief.sections, t]);

  function dismiss(entry: BriefItem) {
    setHidden((previous) => new Set(previous).add(entry.key));
    void dismissBriefItemAction({ itemKey: entry.key, fingerprint: entry.fingerprint }).then((result) => {
      if (!result.ok) {
        setHidden((previous) => {
          const next = new Set(previous);
          next.delete(entry.key);
          return next;
        });
        toast.error(t("dismissFailed"));
      }
    });
  }

  function startSuggestion(entry: BriefItem) {
    const suggestion = entry.suggestion;
    if (!suggestion || "href" in suggestion) return;
    if (suggestion.action === "extendOffer") {
      setExtend(entry);
      return;
    }
    const input: Record<string, unknown> =
      suggestion.action === "createFollowUp"
        ? {
            title: t("followUpTitle", { candidate: entry.values.candidate ?? t("aCandidate") }),
            description: null,
            priority: "medium",
            dueDate: brief.dayKey,
            ...suggestion.input,
          }
        : { ...suggestion.input };
    setConfirm({ item: entry, tool: suggestion.tool, input });
  }

  async function runExtend(entry: BriefItem, expiresAtIso: string): Promise<string | undefined> {
    const suggestion = entry.suggestion;
    if (!suggestion || !("tool" in suggestion) || suggestion.action !== "extendOffer") return t("actionFailed");
    const input = { offerId: suggestion.input.offerId, expiresAt: expiresAtIso };
    const preview = await prepareAgentWriteAction("extendOfferDeadline", input);
    if (!preview.ok) return preview.error ?? t("actionFailed");
    const result = await confirmAgentWriteAction("extendOfferDeadline", input, newActionId());
    if (!result.success) return result.error ?? t("actionFailed");
    toast.success(t("confirm.extendOffer.done"));
    setHidden((previous) => new Set(previous).add(entry.key));
    router.refresh();
    return undefined;
  }

  const sections = brief.sections
    .map((section) => ({ ...section, items: section.items.filter((entry) => !hidden.has(entry.key)) }))
    .filter((section) => section.items.length > 0 || section.total > section.items.length);

  if (brief.totalItems === 0 || sections.length === 0) return null;

  return (
    <div className="flex flex-col gap-3 px-5 pb-4 pt-2">
      <p className="flex items-start gap-1.5 text-[13.5px] leading-snug text-soft-ink">
        {summary ? (
          <>
            <Sparkles aria-hidden className="mt-0.5 size-3.5 shrink-0 text-soft-ink" />
            <span>
              {summary.sentences.map((sentence) => sentence.text).join(" ")}
              <span className="sr-only"> {t("aiNote")}</span>
            </span>
          </>
        ) : (
          <span>{fallback}</span>
        )}
      </p>

      {sections.map((section) => (
        <section key={section.section} aria-label={briefSectionTitle(t, section.section)} className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-chrome text-[11.5px] font-medium uppercase tracking-[0.04em] text-soft-ink">
              {briefSectionTitle(t, section.section)}
              <span className="ml-1.5 tabular-nums">{section.total}</span>
            </h3>
            {section.total > section.items.length ? (
              <Link
                href={section.href as Route}
                className="text-[12.5px] font-medium text-near-ink underline-offset-2 hover:underline"
              >
                {t("seeAll", { count: section.total })}
              </Link>
            ) : null}
          </div>
          <ul className="flex flex-col">
            {section.items.map((entry) => {
              const context = briefItemContext(t, entry);
              const suggestion = entry.suggestion;
              return (
                <li
                  key={entry.key}
                  className="group flex items-center gap-2 rounded-[var(--radius-md)] px-2 py-1.5 transition-colors hover:bg-row-wash"
                >
                  <div className="min-w-0 flex-1">
                    <Link
                      href={entry.href as Route}
                      className="block truncate text-[13.5px] font-medium text-near-ink hover:underline"
                    >
                      {briefItemText(t, entry)}
                    </Link>
                    {context ? <p className="truncate text-[12px] text-soft-ink">{context}</p> : null}
                  </div>
                  {suggestion ? (
                    "href" in suggestion ? (
                      <Button asChild variant="outline" size="sm">
                        <Link href={suggestion.href as Route}>{briefActionLabel(t, suggestion.action)}</Link>
                      </Button>
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => startSuggestion(entry)}>
                        {briefActionLabel(t, suggestion.action)}
                      </Button>
                    )
                  ) : null}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0 text-soft-ink"
                    aria-label={t("dismiss")}
                    title={t("dismiss")}
                    onClick={() => dismiss(entry)}
                  >
                    <X className="size-3.5" />
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <ConfirmSuggestionDialog
        target={confirm}
        onClose={() => setConfirm(null)}
        onDone={(entry) => {
          setHidden((previous) => new Set(previous).add(entry.key));
          router.refresh();
        }}
      />

      {extend && extend.suggestion && "tool" in extend.suggestion && extend.suggestion.action === "extendOffer" ? (
        <OfferExtendDialog
          open
          onOpenChange={(open) => {
            if (!open) setExtend(null);
          }}
          applicationId={extend.suggestion.input.applicationId}
          currentExpiresAt={extend.suggestion.currentExpiresAt}
          onSubmit={(expiresAtIso) => runExtend(extend, expiresAtIso)}
        />
      ) : null}
    </div>
  );
}

function ConfirmSuggestionDialog({
  target,
  onClose,
  onDone,
}: {
  target: ConfirmTarget | null;
  onClose: () => void;
  onDone: (entry: BriefItem) => void;
}) {
  const t = useTranslations("features.briefs");
  const [checked, setChecked] = useState<{ key: string; error: string | null } | null>(null);
  const [pending, startTransition] = useTransition();
  const key = target ? `${target.item.key}:${target.tool}` : null;

  useEffect(() => {
    if (!target || !key) return;
    let cancelled = false;
    void prepareAgentWriteAction(target.tool, target.input)
      .then((preview) => {
        if (!cancelled) setChecked({ key, error: preview.ok ? null : (preview.error ?? t("actionFailed")) });
      })
      .catch(() => {
        if (!cancelled) setChecked({ key, error: t("actionFailed") });
      });
    return () => {
      cancelled = true;
    };
  }, [key, target, t]);

  if (!target) return null;
  const suggestion = target.item.suggestion;
  if (!suggestion || "href" in suggestion) return null;
  const action = suggestion.action;
  const values = {
    candidate: target.item.values.candidate ?? t("aCandidate"),
    teammate: target.item.values.teammate ?? t("aTeammate"),
    job: target.item.values.job ?? "",
  };
  const ready = checked?.key === key;
  const error = ready ? checked.error : null;

  function submit() {
    if (!target) return;
    startTransition(async () => {
      const result = await confirmAgentWriteAction(target.tool, target.input, newActionId());
      if (!result.success) {
        toast.error(result.error ?? t("actionFailed"));
        return;
      }
      toast.success(t(`confirm.${action}.done`, values));
      onDone(target.item);
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(`confirm.${action}.title`)}</DialogTitle>
          <DialogDescription>{t(`confirm.${action}.description`, values)}</DialogDescription>
        </DialogHeader>
        {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            {t("cancel")}
          </Button>
          <Button onClick={submit} disabled={pending || !ready || Boolean(error)}>
            {t(`confirm.${action}.confirm`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
