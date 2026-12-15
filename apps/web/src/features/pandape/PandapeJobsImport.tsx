"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo, useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SecretInput } from "@/components/ui/secret-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";

import {
  importPandapeJobsAction,
  listPandapeVacanciesAction,
  loadPandapeStagesAction,
  type PandapeVacancyView,
} from "./actions";
import type { PandapeJobImportOutcome } from "./service";
import {
  MAX_PANDAPE_SELECTION,
  PANDAPE_STAGE_KINDS,
  PANDAPE_VACANCY_STATUSES,
  type PandapeStageKind,
} from "./shared";

type Step = "connect" | "select" | "stages" | "done";
type StageRow = { name: string; kind: PandapeStageKind; processes: number };

const ALL = "all";

/**
 * Pandapé migration, jobs side: list the processes with the client id and
 * secret (kept in this component's memory only), pick some, confirm what each
 * folder means, create the jobs. Candidates come afterwards from Pandapé's
 * export file through the candidate import.
 */
export function PandapeJobsImport() {
  const t = useTranslations("features.pandape.import");
  const tKind = useTranslations("features.pandape.stageKinds");
  const tStatus = useTranslations("features.pandape.statuses");
  const format = useFormatter();
  const [step, setStep] = useState<Step>("connect");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>(ALL);
  const [internalFilter, setInternalFilter] = useState<string>(ALL);
  const [vacancies, setVacancies] = useState<PandapeVacancyView[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [stages, setStages] = useState<StageRow[]>([]);
  const [outcomes, setOutcomes] = useState<PandapeJobImportOutcome[]>([]);
  const [pending, startTransition] = useTransition();

  const credentials = { clientId, clientSecret };
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle
      ? vacancies.filter((vacancy) => `${vacancy.title} ${vacancy.city ?? ""}`.toLowerCase().includes(needle))
      : vacancies;
  }, [vacancies, query]);
  const selectable = visible.filter((vacancy) => !vacancy.importedJobId);
  const allVisibleSelected = selectable.length > 0 && selectable.every((vacancy) => selected.has(vacancy.idVacancy));

  function loadVacancies() {
    startTransition(async () => {
      const result = await listPandapeVacanciesAction({
        ...credentials,
        status: statusFilter === ALL ? null : Number(statusFilter),
        internal: internalFilter === ALL ? null : internalFilter === "internal",
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setVacancies(result.vacancies);
      setTotal(result.total);
      setSelected(new Set());
      setStep("select");
    });
  }

  function toggle(idVacancy: number, checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) {
        if (next.size >= MAX_PANDAPE_SELECTION) {
          toast.error(t("selectionLimit", { max: MAX_PANDAPE_SELECTION }));
          return previous;
        }
        next.add(idVacancy);
      } else next.delete(idVacancy);
      return next;
    });
  }

  function toggleAll(checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const vacancy of selectable) {
        if (!checked) next.delete(vacancy.idVacancy);
        else if (next.size < MAX_PANDAPE_SELECTION) next.add(vacancy.idVacancy);
      }
      return next;
    });
  }

  function loadStages() {
    startTransition(async () => {
      const result = await loadPandapeStagesAction({ ...credentials, vacancyIds: [...selected] });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setStages(result.names.map((entry) => ({ name: entry.name, kind: entry.suggested, processes: entry.processes })));
      setStep("stages");
    });
  }

  function runImport() {
    startTransition(async () => {
      const result = await importPandapeJobsAction({
        ...credentials,
        vacancyIds: [...selected],
        stageKinds: Object.fromEntries(stages.map((stage) => [stage.name, stage.kind])),
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setOutcomes(result.outcomes);
      // The credentials are not needed any more; drop them from memory.
      setClientSecret("");
      setStep("done");
    });
  }

  const created = outcomes.filter((outcome) => outcome.outcome === "created");
  const skipped = outcomes.filter((outcome) => outcome.outcome === "skipped");
  const failed = outcomes.filter((outcome) => outcome.outcome === "failed");

  return (
    <div className="space-y-5">
      {step === "connect" ? (
        <Card className="space-y-4 p-6">
          <div>
            <h2 className="text-base font-semibold text-near-ink">{t("connectTitle")}</h2>
            <p className="text-sm text-soft-ink">{t("connectHelp")}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="pandape-client-id">{t("clientId")}</Label>
              <Input id="pandape-client-id" value={clientId} autoComplete="off" onChange={(event) => setClientId(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pandape-client-secret">{t("clientSecret")}</Label>
              <SecretInput id="pandape-client-secret" value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>{t("statusFilter")}</Label>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger aria-label={t("statusFilter")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t("allStatuses")}</SelectItem>
                  {Object.entries(PANDAPE_VACANCY_STATUSES).map(([value, key]) => (
                    <SelectItem key={value} value={value}>
                      {tStatus(key)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{t("recruitmentFilter")}</Label>
              <Select value={internalFilter} onValueChange={setInternalFilter}>
                <SelectTrigger aria-label={t("recruitmentFilter")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t("allRecruitment")}</SelectItem>
                  <SelectItem value="external">{t("externalRecruitment")}</SelectItem>
                  <SelectItem value="internal">{t("internalRecruitment")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-xs text-soft-ink">{t("credentialsNote")}</p>
          <Button onClick={loadVacancies} disabled={pending || !clientId.trim() || !clientSecret.trim()}>
            {pending ? t("loading") : t("loadProcesses")}
          </Button>
        </Card>
      ) : null}

      {step === "select" ? (
        <Card className="space-y-4 p-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-near-ink">{t("selectTitle")}</h2>
              <p className="text-sm text-soft-ink">
                {t("selectHelp", { shown: vacancies.length, total })}
              </p>
            </div>
            <Input
              className="w-64"
              placeholder={t("search")}
              aria-label={t("search")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="max-h-[28rem] overflow-auto rounded-[var(--radius-lg)] border border-mist-border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-card text-left text-xs text-soft-ink">
                <tr>
                  <th className="w-10 px-3 py-2">
                    <Checkbox
                      aria-label={t("selectAll")}
                      checked={allVisibleSelected}
                      onCheckedChange={(value) => toggleAll(value === true)}
                    />
                  </th>
                  <th className="px-3 py-2">{t("columns.process")}</th>
                  <th className="px-3 py-2">{t("columns.city")}</th>
                  <th className="px-3 py-2">{t("columns.status")}</th>
                  <th className="px-3 py-2 text-right">{t("columns.openings")}</th>
                  <th className="px-3 py-2">{t("columns.published")}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((vacancy) => (
                  <tr key={vacancy.idVacancy} className="border-t border-hairline">
                    <td className="px-3 py-2">
                      <Checkbox
                        aria-label={vacancy.title}
                        disabled={Boolean(vacancy.importedJobId)}
                        checked={selected.has(vacancy.idVacancy)}
                        onCheckedChange={(value) => toggle(vacancy.idVacancy, value === true)}
                      />
                    </td>
                    <td className="px-3 py-2 text-near-ink">
                      {vacancy.title}
                      {vacancy.importedJobId ? (
                        <Link
                          href={`/dashboard/jobs/${vacancy.importedJobId}` as Route}
                          className="ml-2 text-xs text-primary underline-offset-2 hover:underline"
                        >
                          {t("alreadyImported")}
                        </Link>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-soft-ink">{vacancy.city ?? "—"}</td>
                    <td className="px-3 py-2">
                      <StatusPill tone={vacancy.status === "published" ? "success" : "neutral"}>
                        {tStatus(vacancy.status)}
                      </StatusPill>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{vacancy.openings}</td>
                    <td className="px-3 py-2 text-soft-ink">
                      {vacancy.publishedAt ? format.dateTime(new Date(vacancy.publishedAt), { dateStyle: "medium" }) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button variant="outline" onClick={() => setStep("connect")} disabled={pending}>
              {t("back")}
            </Button>
            <Button onClick={loadStages} disabled={pending || selected.size === 0}>
              {pending ? t("loading") : t("mapStages", { count: selected.size })}
            </Button>
          </div>
        </Card>
      ) : null}

      {step === "stages" ? (
        <Card className="space-y-4 p-6">
          <div>
            <h2 className="text-base font-semibold text-near-ink">{t("stagesTitle")}</h2>
            <p className="text-sm text-soft-ink">{t("stagesHelp")}</p>
          </div>
          <div className="overflow-auto rounded-[var(--radius-lg)] border border-mist-border">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-soft-ink">
                <tr>
                  <th className="px-3 py-2">{t("columns.folder")}</th>
                  <th className="px-3 py-2 text-right">{t("columns.processes")}</th>
                  <th className="px-3 py-2">{t("columns.kind")}</th>
                </tr>
              </thead>
              <tbody>
                {stages.map((stage) => (
                  <tr key={stage.name} className="border-t border-hairline">
                    <td className="px-3 py-2 text-near-ink">{stage.name}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{stage.processes}</td>
                    <td className="px-3 py-2">
                      <Select
                        value={stage.kind}
                        onValueChange={(value) =>
                          setStages((previous) =>
                            previous.map((entry) =>
                              entry.name === stage.name ? { ...entry, kind: value as PandapeStageKind } : entry,
                            ),
                          )
                        }
                      >
                        <SelectTrigger className="w-48" aria-label={t("kindFor", { folder: stage.name })}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {PANDAPE_STAGE_KINDS.map((kind) => (
                            <SelectItem key={kind} value={kind}>
                              {tKind(kind)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-soft-ink">{t("statusNote")}</p>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button variant="outline" onClick={() => setStep("select")} disabled={pending}>
              {t("back")}
            </Button>
            <Button onClick={runImport} disabled={pending}>
              {pending ? t("importing") : t("importJobs", { count: selected.size })}
            </Button>
          </div>
        </Card>
      ) : null}

      {step === "done" ? (
        <Card className="space-y-4 p-6">
          <div>
            <h2 className="text-base font-semibold text-near-ink">{t("doneTitle")}</h2>
            <p className="text-sm text-soft-ink">
              {t("doneSummary", { created: created.length, skipped: skipped.length, failed: failed.length })}
            </p>
          </div>
          <ul className="space-y-1.5 text-sm">
            {outcomes.map((outcome) =>
              outcome.outcome === "failed" ? null : (
                <li key={outcome.idVacancy} className="flex items-center gap-2">
                  <StatusPill tone={outcome.outcome === "created" ? "success" : "neutral"}>
                    {t(outcome.outcome === "created" ? "created" : "skipped")}
                  </StatusPill>
                  <Link href={`/dashboard/jobs/${outcome.jobId}` as Route} className="text-near-ink underline-offset-2 hover:underline">
                    {outcome.title}
                  </Link>
                </li>
              ),
            )}
            {failed.map((outcome) => (
              <li key={outcome.idVacancy} className="flex items-center gap-2">
                <StatusPill tone="danger">{t("failed")}</StatusPill>
                <span className="text-near-ink">{outcome.title}</span>
              </li>
            ))}
          </ul>
          <p className="text-sm text-soft-ink">{t("candidatesNext")}</p>
          <div className="flex flex-wrap gap-3">
            <Button asChild>
              <Link href={"/dashboard/candidates?import=pandape" as Route}>{t("importCandidates")}</Link>
            </Button>
            <Button variant="outline" onClick={() => setStep("connect")}>
              {t("importMore")}
            </Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
