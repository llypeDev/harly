"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import {
  IMPORT_ROW_FILTERS,
  type ImportDecision,
  type ImportDecisionGroup,
  type ImportReviewRow,
  type ImportRowFilter,
  type ImportRunSummary,
  type ImportRunView,
  type ImportSource,
} from "./import-types";

const SOURCE_NAMES: Record<Exclude<ImportSource, "csv">, string> = {
  greenhouse: "Greenhouse",
  workable: "Workable",
  ashby: "Ashby",
  lever: "Lever",
  join: "JOIN",
  pandape: "Pandapé",
};

export function useImportSourceName() {
  const t = useTranslations("features.candidates.importCandidatesDrawer");
  return (source: ImportSource) => (source === "csv" ? t("sources.csv") : SOURCE_NAMES[source]);
}

/** The importer's unfinished imports, shown when the drawer opens. */
export function UnfinishedImports({
  runs,
  pending,
  onOpen,
  onDiscard,
}: {
  runs: ImportRunSummary[];
  pending: boolean;
  onOpen: (importId: string) => void;
  onDiscard: (importId: string) => void;
}) {
  const t = useTranslations("features.candidates.importCandidatesDrawer");
  const sourceName = useImportSourceName();
  if (runs.length === 0) return null;
  return (
    <section className="space-y-2 rounded-lg border bg-muted/20 p-4" aria-labelledby="unfinished-imports">
      <div className="space-y-0.5">
        <h3 id="unfinished-imports" className="text-sm font-medium">
          {t("unfinished.title")}
        </h3>
        <p className="text-xs text-muted-foreground">{t("unfinished.description")}</p>
      </div>
      <ul className="divide-y">
        {runs.map((run) => (
          <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0 space-y-0.5">
              <p className="truncate text-sm">
                {t("unfinished.row", { source: sourceName(run.source), job: run.jobTitle || t("talentPool") })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(`statuses.${run.status}`)}
                {" · "}
                {run.status === "running"
                  ? t("progress.count", { processed: run.processedRows, total: run.totalRows })
                  : t("unfinished.rows", { count: run.totalRows })}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => onDiscard(run.id)}
              >
                {run.status === "running" ? t("progress.cancel") : t("unfinished.discard")}
              </Button>
              <Button size="sm" disabled={pending} onClick={() => onOpen(run.id)}>
                {run.status === "running" ? t("unfinished.showProgress") : t("unfinished.review")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function useReasonList() {
  const t = useTranslations("features.candidates.importCandidatesDrawer");
  const locale = useLocale();
  return (reasons: string[]) =>
    new Intl.ListFormat(locale, { type: "conjunction" }).format(
      reasons.map((reason) => t(`reasons.${reason}`)),
    );
}

function rowProblem(
  t: ReturnType<typeof useTranslations>,
  row: ImportReviewRow,
): string | null {
  if (row.errorCode) return t(`rowErrors.${row.errorCode}`);
  if (row.issue) return t(`issues.${row.issue}`);
  return null;
}

/** The preview: what each row will do, with decisions the importer can change. */
export function ImportReview({
  view,
  pending,
  onFilter,
  onMore,
  onDecision,
  onUpdateExisting,
}: {
  view: ImportRunView;
  pending: boolean;
  onFilter: (filter: ImportRowFilter) => void;
  onMore: () => void;
  onDecision: (target: { rowIds?: string[]; group?: ImportDecisionGroup }, decision: ImportDecision) => void;
  onUpdateExisting: (value: boolean) => void;
}) {
  const t = useTranslations("features.candidates.importCandidatesDrawer");
  const sourceName = useImportSourceName();
  const reasonList = useReasonList();
  const { run } = view;

  const groups: { group: ImportDecisionGroup; count: number; options: ImportDecision[] }[] = [
    { group: "strong", count: run.plan.strong, options: ["merge", "create", "skip"] },
    { group: "possible", count: run.plan.possible, options: ["merge", "create", "skip"] },
  ];

  return (
    <div className="space-y-5">
      <div className="space-y-2 rounded-lg border bg-muted/30 p-4 text-sm">
        <p>
          {t("review.summary", {
            total: run.totalRows,
            source: run.fileName ?? sourceName(run.source),
            create: run.plan.create,
            merge: run.plan.merge,
            skip: run.plan.skip,
          })}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {run.plan.strong > 0 ? (
            <Badge variant="info">{t("review.strongCount", { count: run.plan.strong })}</Badge>
          ) : null}
          {run.plan.possible > 0 ? (
            <Badge variant="warning">{t("review.possibleCount", { count: run.plan.possible })}</Badge>
          ) : null}
          {run.plan.problems > 0 ? (
            <Badge variant="danger">{t("review.problemCount", { count: run.plan.problems })}</Badge>
          ) : null}
          {run.plan.inJob > 0 ? (
            <Badge variant="neutral">{t("review.inJobCount", { count: run.plan.inJob })}</Badge>
          ) : null}
        </div>
        {run.skippedAtSource > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("skippedSummary", { count: run.skippedAtSource, source: sourceName(run.source) })}
          </p>
        ) : null}
      </div>

      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <Label htmlFor="import-update-existing">{t("review.updateExisting")}</Label>
          <p className="text-xs text-muted-foreground">{t("review.updateExistingHelp")}</p>
        </div>
        <Switch
          id="import-update-existing"
          checked={run.updateExisting}
          disabled={pending}
          onCheckedChange={onUpdateExisting}
        />
      </div>

      {groups.some((group) => group.count > 0) ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {groups
            .filter((group) => group.count > 0)
            .map((group) => (
              <div key={group.group} className="space-y-1.5">
                <Label htmlFor={`import-group-${group.group}`} className="font-normal text-muted-foreground">
                  {t(`review.groupLabel.${group.group}`, { count: group.count })}
                </Label>
                <Select
                  value=""
                  disabled={pending}
                  onValueChange={(value) => onDecision({ group: group.group }, value as ImportDecision)}
                >
                  <SelectTrigger id={`import-group-${group.group}`} className="w-full">
                    <SelectValue placeholder={t("review.applyToAll")} />
                  </SelectTrigger>
                  <SelectContent>
                    {group.options.map((option) => (
                      <SelectItem key={option} value={option}>
                        {t(`decisions.${option}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
        </div>
      ) : null}

      <div className="space-y-2">
        <SegmentedControl
          aria-label={t("review.filterAria")}
          options={IMPORT_ROW_FILTERS.map((filter) => ({ value: filter, label: t(`filters.${filter}`) }))}
          value={view.filter}
          onValueChange={onFilter}
          className="flex-wrap"
        />
        {view.rows.length === 0 ? (
          <p className="rounded-lg border p-4 text-sm text-muted-foreground">{t("review.empty")}</p>
        ) : (
          <div className="max-h-[26rem] overflow-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12">{t("review.columns.row")}</TableHead>
                  <TableHead>{t("review.columns.imported")}</TableHead>
                  <TableHead>{t("review.columns.match")}</TableHead>
                  <TableHead className="w-36">{t("review.columns.decision")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {view.rows.map((row) => {
                  const problem = rowProblem(t, row);
                  return (
                    <TableRow key={row.id}>
                      <TableCell className="align-top text-muted-foreground tabular-nums">
                        {row.rowNumber}
                      </TableCell>
                      <TableCell className="align-top">
                        <span className="block font-medium">
                          {`${row.firstName} ${row.lastName}`.trim() || t("notProvided")}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {row.email || t("notProvided")}
                        </span>
                      </TableCell>
                      <TableCell className="align-top text-sm">
                        {problem ? (
                          <span className="text-destructive">{problem}</span>
                        ) : row.match ? (
                          <span className="space-y-1">
                            <Link
                              href={`/dashboard/candidates/${row.match.candidateId}`}
                              className="block font-medium underline-offset-4 hover:underline"
                              target="_blank"
                            >
                              {row.match.name}
                            </Link>
                            <span className="block text-xs text-muted-foreground">
                              {t("matchedOn", { reasons: reasonList(row.match.reasons) })}
                            </span>
                            <span className="flex flex-wrap gap-1">
                              <Badge variant={row.match.confidence === "high" ? "info" : "warning"}>
                                {t(row.match.confidence === "high" ? "filters.strong" : "filters.possible")}
                              </Badge>
                              {row.match.inJob ? (
                                <Badge variant="neutral">{t("review.inJobBadge")}</Badge>
                              ) : null}
                            </span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{t("review.noMatch")}</span>
                        )}
                      </TableCell>
                      <TableCell className="align-top">
                        {row.allowed.length > 1 ? (
                          <Select
                            value={row.decision}
                            disabled={pending}
                            onValueChange={(value) =>
                              onDecision({ rowIds: [row.id] }, value as ImportDecision)
                            }
                          >
                            <SelectTrigger
                              className="w-full"
                              aria-label={t("review.decisionAria", { row: row.rowNumber })}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {row.allowed.map((option) => (
                                <SelectItem key={option} value={option}>
                                  {t(`decisions.${option}`)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <span className="text-sm text-muted-foreground">
                            {t(`decisions.${row.decision}`)}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        {view.rows.length < view.filterTotal ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{t("review.showing", { shown: view.rows.length, total: view.filterTotal })}</span>
            <Button variant="link" size="sm" className="h-auto px-0" disabled={pending} onClick={onMore}>
              {t("review.showMore")}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A running import: its progress, while the drawer drives it. */
export function ImportProgress({ run }: { run: ImportRunSummary }) {
  const t = useTranslations("features.candidates.importCandidatesDrawer");
  const percent = run.totalRows > 0 ? Math.round((run.processedRows / run.totalRows) * 100) : 0;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium">{t("importing")}</span>
          <span className="tabular-nums text-muted-foreground">
            {t("progress.count", { processed: run.processedRows, total: run.totalRows })}
          </span>
        </div>
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-label={t("importing")}
          className="h-2 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <ImportCounts run={run} />
      <p className="text-xs text-muted-foreground">{t("progress.background")}</p>
    </div>
  );
}

function ImportCounts({ run }: { run: ImportRunSummary }) {
  const t = useTranslations("features.candidates.importCandidatesDrawer");
  const items = [
    run.createdCount > 0 ? t("result.created", { count: run.createdCount }) : null,
    run.mergedCount > 0 ? t("result.merged", { count: run.mergedCount }) : null,
    run.alreadyInJobCount > 0 ? t("alreadyInPipeline", { count: run.alreadyInJobCount }) : null,
    run.skippedCount > 0 ? t("result.skipped", { count: run.skippedCount }) : null,
    run.failedCount > 0 ? t("result.failed", { count: run.failedCount }) : null,
  ].filter((item): item is string => Boolean(item));
  if (items.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

/** An import that ended: what it did and the rows it could not take. */
export function ImportResult({ view }: { view: ImportRunView }) {
  const t = useTranslations("features.candidates.importCandidatesDrawer");
  const sourceName = useImportSourceName();
  const { run } = view;
  const problems = view.rows.filter((row) => row.issue || row.errorCode);
  return (
    <div className="space-y-3 rounded-lg border bg-muted/30 p-4 text-sm">
      <p className="font-medium text-foreground">{t(`result.title.${run.status}`)}</p>
      {run.failureCode ? (
        <p className="text-destructive">{t(`failures.${run.failureCode}`)}</p>
      ) : null}
      <ImportCounts run={run} />
      {run.skippedAtSource > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("skippedSummary", { count: run.skippedAtSource, source: sourceName(run.source) })}
        </p>
      ) : null}
      {problems.length > 0 ? (
        <div className="space-y-1.5">
          <p className="font-medium text-foreground">
            {t("skippedRows", { count: view.filterTotal })}
          </p>
          <ul className="max-h-40 space-y-1 overflow-auto text-xs text-muted-foreground">
            {problems.map((row) => (
              <li key={row.id}>
                {t("rowError", { row: row.rowNumber, reason: rowProblem(t, row) ?? "" })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
