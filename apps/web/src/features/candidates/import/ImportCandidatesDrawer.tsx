"use client";

import type { ComponentType } from "react";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Download, FileInput, FileSpreadsheet, Upload } from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import {
  cancelCandidateImportAction,
  continueCandidateImportAction,
  getCandidateImportAction,
  listCandidateImportsAction,
  setCandidateImportDecisionAction,
  setCandidateImportUpdateExistingAction,
  stageAshbyImportAction,
  stageCsvImportAction,
  stageGreenhouseImportAction,
  stagePandapeImportAction,
  stageJoinImportAction,
  stageLeverImportAction,
  stageWorkableImportAction,
  startCandidateImportAction,
  type StageImportActionResult,
} from "@/features/candidates/import/actions";
import {
  ImportProgress,
  ImportResult,
  ImportReview,
  UnfinishedImports,
} from "@/features/candidates/import/ImportRunPanel";
import type {
  ImportDecision,
  ImportDecisionGroup,
  ImportRowFilter,
  ImportRunSummary,
  ImportRunView,
  ImportSource,
} from "@/features/candidates/import/import-types";
import {
  autoMapColumns,
  IMPORT_FIELDS,
  type ImportFieldKey,
  type ImportMapping,
} from "@/features/candidates/import/mapping";
import {
  autoMapCustomFieldColumns,
  buildCandidateImportRows,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_ROWS,
  prepareCandidateImport,
  prepareCandidateImportRows,
  validateCandidateImportMapping,
  type CandidateImportValues,
  type PreparedCandidateImport,
  type CustomFieldImportMapping,
} from "@/features/candidates/import/candidate-import";
import { getCustomFieldFormDefinitionsAction } from "@/features/custom-fields/actions";
import {
  decodeExportFile,
  isPandapeExport,
  pandapeExportColumns,
  pandapeRowValues,
  type PandapeExportColumns,
} from "@/features/pandape/export";
import { isXlsxFile, readXlsxFirstSheet } from "@/lib/xlsx";
import type { CustomFieldDefinitionView } from "@/features/custom-fields/shared";
import {
  AshbyLogo,
  GreenhouseLogo,
  JoinLogo,
  LeverLogo,
  WorkableLogo,
} from "@/components/ui/icons/brands";
import { DrawerLayout } from "@/features/candidates/DrawerLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/secret-input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetClose, SheetTrigger } from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

export type ImportJobOption = { id: string; title: string };
export type { ImportSource };

type SourceOption = {
  value: ImportSource;
  /** Vendor name. CSV has none and uses the translated "CSV file" label. */
  label?: string;
  /** Small mark shown in the source picker and next to the credentials heading. */
  logo: ComponentType<{ className?: string }>;
};

const IMPORT_SOURCE_OPTIONS: SourceOption[] = [
  {
    value: "csv",
    logo: FileSpreadsheet,
  },
  {
    value: "greenhouse",
    label: "Greenhouse",
    logo: GreenhouseLogo,
  },
  {
    value: "workable",
    label: "Workable",
    logo: WorkableLogo,
  },
  {
    value: "ashby",
    label: "Ashby",
    logo: AshbyLogo,
  },
  {
    value: "lever",
    label: "Lever",
    logo: LeverLogo,
  },
  {
    value: "join",
    label: "JOIN.com",
    logo: JoinLogo,
  },
  {
    value: "pandape",
    label: "Pandapé",
    logo: FileInput,
  },
];

/** Rows one Pandapé export may hold (a month is ~5,000); staged 500 at a time. */
const PANDAPE_ROW_LIMIT = 20_000;
const PANDAPE_MAX_FILE_BYTES = 25 * 1024 * 1024;
const PANDAPE_CHUNK = 500;
const TALENT_POOL = "__pool__";
const FILE_ACCEPT =
  ".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const UNMAPPED = "__unmapped__";
const PREVIEW_ROWS = 5;

type ParsedFile = {
  fileName: string;
  headers: string[];
  dataRows: string[][];
  truncated: boolean;
  mapping: ImportMapping;
  /** Columns mapped to candidate custom fields, by field key. */
  customMapping: CustomFieldImportMapping;
  /** Set when the file is Pandapé's candidate export: its column positions. */
  pandape?: PandapeExportColumns;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function ImportCandidatesDrawer({
  jobs,
  initialSource,
}: {
  jobs: ImportJobOption[];
  initialSource?: ImportSource;
}) {
  const t = useTranslations("features.candidates.importCandidatesDrawer");
  const tField = useTranslations("labels.candidates.importFields");
  const router = useRouter();
  const [open, setOpen] = useState(Boolean(initialSource));
  const [jobId, setJobId] = useState<string>(jobs[0]?.id ?? "");
  const [source, setSource] = useState<ImportSource>(initialSource ?? "csv");
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [view, setView] = useState<ImportRunView | null>(null);
  const [unfinished, setUnfinished] = useState<ImportRunSummary[]>([]);
  const [greenhouseApiKey, setGreenhouseApiKey] = useState("");
  const [workableSubdomain, setWorkableSubdomain] = useState("");
  const [workableApiToken, setWorkableApiToken] = useState("");
  const [ashbyApiKey, setAshbyApiKey] = useState("");
  const [leverApiKey, setLeverApiKey] = useState("");
  const [joinApiToken, setJoinApiToken] = useState("");
  const [pandapeFallback, setPandapeFallback] = useState<string>(TALENT_POOL);
  const [isPending, startTransition] = useTransition();
  // The running import this drawer is writing, batch after batch, while open.
  const openRef = useRef(open);
  const drivingRef = useRef<string | null>(null);

  const [customFields, setCustomFields] = useState<CustomFieldDefinitionView[]>([]);

  useEffect(() => {
    openRef.current = open;
    if (!open) return;
    let cancelled = false;
    void listCandidateImportsAction().then((runs) => {
      if (!cancelled) setUnfinished(runs);
    });
    // Candidate custom fields a CSV column can fill.
    getCustomFieldFormDefinitionsAction("candidate")
      .then((definitions) => {
        if (!cancelled) setCustomFields(definitions);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  function reset() {
    setSource(initialSource ?? "csv");
    setFile(null);
    setView(null);
    setGreenhouseApiKey("");
    setWorkableSubdomain("");
    setWorkableApiToken("");
    setAshbyApiKey("");
    setLeverApiKey("");
    setJoinApiToken("");
    setPandapeFallback(TALENT_POOL);
  }

  async function handleFile(selected: File) {
    if (selected.size > (source === "pandape" ? PANDAPE_MAX_FILE_BYTES : MAX_IMPORT_FILE_BYTES)) {
      toast.error(t("fileTooLarge"));
      return;
    }
    const limit = source === "pandape" ? PANDAPE_ROW_LIMIT : MAX_IMPORT_ROWS;
    let prepared: PreparedCandidateImport;
    if (isXlsxFile(selected)) {
      try {
        prepared = prepareCandidateImportRows(
          await readXlsxFirstSheet(await selected.arrayBuffer()),
          ",",
          limit,
        );
      } catch {
        toast.error(t("fileErrors.unreadableXlsx"));
        return;
      }
    } else if (source === "pandape") {
      // Pandapé writes its CSV as UTF-16 without a byte order mark.
      prepared = prepareCandidateImport(decodeExportFile(await selected.arrayBuffer()), limit);
    } else {
      prepared = prepareCandidateImport(await selected.text(), limit);
    }
    if ("error" in prepared) {
      const error = prepared.error;
      toast.error(
        error.code === "duplicateHeader"
          ? t("fileErrors.duplicateHeader", { header: error.header })
          : t(`fileErrors.${error.code}`),
      );
      return;
    }
    const pandape =
      source === "pandape" && isPandapeExport(prepared.headers)
        ? pandapeExportColumns(prepared.headers)
        : undefined;
    if (source === "pandape" && !pandape) {
      toast.error(t("fileErrors.notPandapeExport"));
      return;
    }
    setFile({
      fileName: selected.name,
      headers: prepared.headers,
      dataRows: prepared.dataRows,
      truncated: prepared.truncated,
      pandape,
      ...(() => {
        const mapping = autoMapColumns(prepared.headers);
        return {
          mapping,
          customMapping: autoMapCustomFieldColumns(
            prepared.headers,
            customFields,
            Object.values(mapping).filter((index): index is number => index !== undefined),
          ),
        };
      })(),
    });
  }

  function setCustomMapping(key: string, value: string) {
    setFile((prev) => {
      if (!prev) return prev;
      const customMapping = { ...prev.customMapping };
      if (value === UNMAPPED) delete customMapping[key];
      else customMapping[key] = Number(value);
      return { ...prev, customMapping };
    });
  }

  function setMapping(field: ImportFieldKey, value: string) {
    setFile((prev) => {
      if (!prev) return prev;
      const mapping = { ...prev.mapping };
      if (value === UNMAPPED) {
        delete mapping[field];
      } else {
        mapping[field] = Number(value);
      }
      return { ...prev, mapping };
    });
  }

  const rowsToImport = useMemo(() => {
    if (!file) return [];
    if (!file.pandape) return buildCandidateImportRows(file);
    const columns = file.pandape;
    // Profile, history and routing come from the export; custom fields from the mapping.
    return file.dataRows.map((cells, index) => {
      const values: Record<string, string> = pandapeRowValues(cells, columns);
      for (const [key, column] of Object.entries(file.customMapping)) {
        const value = (cells[column] ?? "").trim();
        if (value) values[`cf:${key}`] = value;
      }
      return { rowNumber: index + 2, values: values as CandidateImportValues };
    });
  }, [file]);
  const pandapeRouted = file?.pandape
    ? rowsToImport.filter((row) => (row.values as Record<string, string>)["meta:vacancies"]).length
    : 0;

  const mappingIssue =
    file && !file.pandape ? validateCandidateImportMapping(file.mapping, file.customMapping) : null;
  const mappingError = mappingIssue
    ? t(`mappingErrors.${mappingIssue}`, {
        fullName: tField("fullName"),
        firstName: tField("firstName"),
        lastName: tField("lastName"),
        email: tField("email"),
      })
    : null;

  const validRowCount = rowsToImport.filter(
    (row) => row.values.firstName && row.values.lastName && row.values.email,
  ).length;

  const activeSourceOption = IMPORT_SOURCE_OPTIONS.find(
    (option) => option.value === (view?.run.source ?? source),
  );
  const ActiveSourceLogo = activeSourceOption?.logo;

  function sourceLabel(option: SourceOption) {
    return option.label ?? t("sources.csv");
  }

  /** Opens an import; a running one is driven from here while the drawer is open. */
  async function openImport(importId: string, filter: ImportRowFilter = "attention") {
    const result = await getCandidateImportAction({ importId, filter });
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    let next = result.view;
    // Nothing needs a look: show every row instead of an empty table.
    if (next.run.status === "ready" && filter === "attention" && next.filterTotal === 0) {
      const all = await getCandidateImportAction({ importId, filter: "all" });
      if (all.success) next = all.view;
    }
    if (next.run.status !== "ready" && next.run.status !== "running") {
      const problems = await getCandidateImportAction({ importId, filter: "problems" });
      if (problems.success) next = problems.view;
    }
    setView(next);
    if (next.run.status === "running") void drive(importId);
  }

  async function drive(importId: string) {
    if (drivingRef.current === importId) return;
    drivingRef.current = importId;
    try {
      while (openRef.current && drivingRef.current === importId) {
        const result = await continueCandidateImportAction({ importId });
        if (!result.success) {
          toast.error(result.error);
          break;
        }
        if (drivingRef.current !== importId) break;
        setView(result.view);
        const { run } = result.view;
        if (run.status !== "running") {
          router.refresh();
          if (run.status === "completed") {
            toast.success(t("result.title.completed"));
          } else if (run.failureCode) {
            toast.error(t(`failures.${run.failureCode}`));
          }
          break;
        }
        // Another process holds the import for now: check back shortly.
        if (result.busy) await sleep(3_000);
      }
    } finally {
      if (drivingRef.current === importId) drivingRef.current = null;
    }
  }

  function afterStage(result: StageImportActionResult) {
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    return openImport(result.importId);
  }

  function stageCsv() {
    if (!file) return;
    if (file.pandape) {
      stagePandape(file.fileName);
      return;
    }
    if (!jobId) return;
    startTransition(async () => {
      await afterStage(
        await stageCsvImportAction({
          jobId,
          fileName: file.fileName,
          rows: rowsToImport,
        }),
      );
    });
  }

  /** A Pandapé export is staged 500 rows at a time into one import. */
  function stagePandape(fileName: string) {
    startTransition(async () => {
      let importId: string | null = null;
      for (let start = 0; start < rowsToImport.length; start += PANDAPE_CHUNK) {
        const result = await stagePandapeImportAction({
          jobId: pandapeFallback === TALENT_POOL ? null : pandapeFallback,
          fileName,
          appendTo: importId,
          rows: rowsToImport.slice(start, start + PANDAPE_CHUNK),
        });
        if (!result.success) {
          toast.error(result.error);
          if (importId) await openImport(importId);
          return;
        }
        importId = result.importId;
      }
      if (importId) await openImport(importId);
    });
  }

  function stageProvider(run: () => Promise<StageImportActionResult>) {
    if (!jobId) return;
    startTransition(async () => {
      await afterStage(await run());
    });
  }

  function changeFilter(filter: ImportRowFilter) {
    if (!view) return;
    startTransition(async () => {
      const result = await getCandidateImportAction({ importId: view.run.id, filter });
      if (result.success) setView(result.view);
      else toast.error(result.error);
    });
  }

  function showMore() {
    if (!view) return;
    startTransition(async () => {
      const result = await getCandidateImportAction({
        importId: view.run.id,
        filter: view.filter,
        offset: view.rows.length,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setView({ ...result.view, rows: [...view.rows, ...result.view.rows] });
    });
  }

  function decide(target: { rowIds?: string[]; group?: ImportDecisionGroup }, decision: ImportDecision) {
    if (!view) return;
    startTransition(async () => {
      const result = await setCandidateImportDecisionAction({
        importId: view.run.id,
        decision,
        ...target,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      const refreshed = await getCandidateImportAction({ importId: view.run.id, filter: view.filter });
      if (refreshed.success) setView(refreshed.view);
    });
  }

  function setUpdateExisting(updateExisting: boolean) {
    if (!view) return;
    startTransition(async () => {
      const result = await setCandidateImportUpdateExistingAction({
        importId: view.run.id,
        updateExisting,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setView({ ...view, run: { ...view.run, updateExisting } });
    });
  }

  function startImport() {
    if (!view) return;
    const importId = view.run.id;
    startTransition(async () => {
      const result = await startCandidateImportAction({ importId });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setView({ ...view, run: { ...view.run, status: "running" } });
      void drive(importId);
    });
  }

  function discard(importId: string) {
    startTransition(async () => {
      const result = await cancelCandidateImportAction({ importId });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      if (drivingRef.current === importId) drivingRef.current = null;
      toast.success(t("unfinished.discarded"));
      setUnfinished((runs) => runs.filter((run) => run.id !== importId));
      if (view?.run.id === importId) {
        setView(null);
        router.refresh();
      }
    });
  }

  function importMore() {
    drivingRef.current = null;
    setView(null);
    setFile(null);
    void listCandidateImportsAction().then(setUnfinished);
  }

  function downloadTemplate() {
    const csv =
      "First name,Last name,Email,Phone,Location,LinkedIn URL,GitHub URL,Website URL,Headline\r\nAda,Lovelace,ada@example.com,+56 9 1234 5678,Santiago,https://linkedin.com/in/ada,,,Mathematician";
    const url = URL.createObjectURL(
      new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "harly-candidate-import-template.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Sheet
      open={open}
      mobilePresentation="bottom-on-mobile"
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <SheetTrigger asChild>
        <Button variant="outline">
          <Upload className="size-4" />
          {t("importCandidates")}
        </Button>
      </SheetTrigger>
      <DrawerLayout
        title={
          <span className="flex items-center gap-2">
            {ActiveSourceLogo ? (
              <ActiveSourceLogo className="size-5 shrink-0" />
            ) : null}
            {t("importCandidates")}
          </span>
        }
        description={t("description")}
        className="sm:max-w-2xl"
        footer={
          <>
            {view?.run.status === "ready" ? (
              <>
                <Button
                  variant="outline"
                  disabled={isPending}
                  onClick={() => discard(view.run.id)}
                >
                  {t("review.discard")}
                </Button>
                <Button
                  onClick={startImport}
                  disabled={isPending || view.run.plan.create + view.run.plan.merge === 0}
                >
                  {t("importCount", { count: view.run.plan.create + view.run.plan.merge })}
                </Button>
              </>
            ) : view?.run.status === "running" ? (
              <>
                <Button
                  variant="outline"
                  disabled={isPending}
                  onClick={() => discard(view.run.id)}
                >
                  {t("progress.cancel")}
                </Button>
                <SheetClose asChild>
                  <Button>{t("close")}</Button>
                </SheetClose>
              </>
            ) : view ? (
              <>
                <Button variant="outline" onClick={importMore}>
                  {t("result.importMore")}
                </Button>
                <SheetClose asChild>
                  <Button>{t("close")}</Button>
                </SheetClose>
              </>
            ) : (
              <>
                <SheetClose asChild>
                  <Button variant="outline" disabled={isPending}>
                    {t("cancel")}
                  </Button>
                </SheetClose>
                {source === "csv" || source === "pandape" ? (
                  <Button
                    onClick={stageCsv}
                    disabled={
                      !file ||
                      (!jobId && !file.pandape) ||
                      validRowCount === 0 ||
                      Boolean(mappingError) ||
                      isPending
                    }
                  >
                    {isPending ? t("analyzing") : t("reviewCount", { count: rowsToImport.length })}
                  </Button>
                ) : null}
              </>
            )}
          </>
        }
      >
        {view ? (
          view.run.status === "ready" ? (
            <ImportReview
              view={view}
              pending={isPending}
              onFilter={changeFilter}
              onMore={showMore}
              onDecision={decide}
              onUpdateExisting={setUpdateExisting}
            />
          ) : view.run.status === "running" ? (
            <ImportProgress run={view.run} />
          ) : (
            <ImportResult view={view} />
          )
        ) : jobs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("noJobs")}
          </p>
        ) : (
          <div className="space-y-5">
            <UnfinishedImports
              runs={unfinished}
              pending={isPending}
              onOpen={(importId) => startTransition(() => openImport(importId))}
              onDiscard={discard}
            />

            <div className="space-y-2">
              <Label htmlFor="import-job">{t("jobLabel")}</Label>
              <Select value={jobId} onValueChange={setJobId}>
                <SelectTrigger id="import-job" className="w-full">
                  <SelectValue placeholder={t("selectJob")} />
                </SelectTrigger>
                <SelectContent>
                  {jobs.map((job) => (
                    <SelectItem key={job.id} value={job.id}>
                      {job.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label>{t("sourceLabel")}</Label>
              <div
                role="radiogroup"
                aria-label={t("importSourceAria")}
                className="grid grid-cols-2 gap-2 sm:grid-cols-3"
              >
                {IMPORT_SOURCE_OPTIONS.map((option) => {
                  const active = source === option.value;
                  const Logo = option.logo;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        setSource(option.value);
                        setFile(null);
                      }}
                      className={cn(
                        "group flex flex-col items-start gap-2 rounded-lg border p-3 text-left transition-colors",
                        active
                          ? "border-primary bg-primary/5 ring-1 ring-primary"
                          : "border-border hover:border-primary/40 hover:bg-muted/40",
                      )}
                    >
                      <span className="flex size-9 items-center justify-center rounded-md bg-muted/60">
                        <Logo className="size-5" />
                      </span>
                      <span className="space-y-0.5">
                        <span className="block text-sm font-medium leading-tight">
                          {sourceLabel(option)}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {t(`sourceHints.${option.value}`)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {source === "csv" || source === "pandape" ? (
              <div className="space-y-2">
                <Label htmlFor="import-file">
                  {source === "pandape" ? t("pandapeFileLabel") : t("sources.csv")}
                </Label>
                <Input
                  id="import-file"
                  type="file"
                  accept={FILE_ACCEPT}
                  onChange={(e) => {
                    const selected = e.target.files?.[0];
                    if (selected) void handleFile(selected);
                    e.target.value = "";
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  {source === "pandape" ? t("pandapeHelp") : t("csvHelp")}
                </p>
                {source === "csv" ? (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto px-0"
                    onClick={downloadTemplate}
                  >
                    <Download className="size-3.5" />
                    {t("downloadTemplate")}
                  </Button>
                ) : null}
                {file?.pandape ? (
                  <div className="space-y-2 rounded-lg border bg-muted/20 p-3 text-xs text-muted-foreground">
                    <p>
                      {t("pandapeRecognized", {
                        total: rowsToImport.length,
                        routed: pandapeRouted,
                      })}
                    </p>
                    <div className="space-y-1">
                      <Label htmlFor="pandape-fallback" className="text-xs text-foreground">
                        {t("pandapeFallbackLabel")}
                      </Label>
                      <Select value={pandapeFallback} onValueChange={setPandapeFallback}>
                        <SelectTrigger id="pandape-fallback">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={TALENT_POOL}>{t("pandapeFallbackPool")}</SelectItem>
                          {jobs.map((job) => (
                            <SelectItem key={job.id} value={job.id}>
                              {job.title}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <p>{t("pandapeSensitive")}</p>
                  </div>
                ) : null}
                {file?.truncated ? (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    {t("truncated", { fileName: file.fileName })}
                  </p>
                ) : null}
              </div>
            ) : null}

            {source === "greenhouse" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <GreenhouseLogo className="size-5" />
                  <Label
                    htmlFor="greenhouse-api-key"
                    className="text-sm font-medium"
                  >
                    {t("greenhouseKeyLabel")}
                  </Label>
                </div>
                <SecretInput
                  id="greenhouse-api-key"
                  value={greenhouseApiKey}
                  onChange={(event) => setGreenhouseApiKey(event.target.value)}
                  placeholder={t("greenhouseKeyPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t("greenhouseHelp")}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    stageProvider(() =>
                      stageGreenhouseImportAction({ jobId, apiKey: greenhouseApiKey }),
                    )
                  }
                  disabled={!jobId || !greenhouseApiKey.trim() || isPending}
                >
                  {isPending ? t("fetching") : t("importGreenhouse")}
                </Button>
              </div>
            ) : null}

            {source === "workable" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <WorkableLogo className="size-5" />
                  <span className="text-sm font-medium">
                    {t("workableCredentials")}
                  </span>
                </div>
                <div className="space-y-1.5">
                  <Label
                    htmlFor="workable-subdomain"
                    className="text-xs text-muted-foreground"
                  >
                    {t("subdomain")}
                  </Label>
                  <Input
                    id="workable-subdomain"
                    autoComplete="off"
                    value={workableSubdomain}
                    onChange={(event) =>
                      setWorkableSubdomain(event.target.value)
                    }
                    placeholder={t("subdomainPlaceholder")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label
                    htmlFor="workable-api-token"
                    className="text-xs text-muted-foreground"
                  >
                    {t("workableTokenLabel")}
                  </Label>
                  <SecretInput
                    id="workable-api-token"
                    value={workableApiToken}
                    onChange={(event) =>
                      setWorkableApiToken(event.target.value)
                    }
                    placeholder={t("workableTokenPlaceholder")}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t.rich("workableHelp", {
                    code: (chunks) => <code>{chunks}</code>,
                  })}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    stageProvider(() =>
                      stageWorkableImportAction({
                        jobId,
                        subdomain: workableSubdomain,
                        apiToken: workableApiToken,
                      }),
                    )
                  }
                  disabled={
                    !jobId ||
                    !workableSubdomain.trim() ||
                    !workableApiToken.trim() ||
                    isPending
                  }
                >
                  {isPending ? t("fetching") : t("importWorkable")}
                </Button>
              </div>
            ) : null}

            {source === "ashby" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <AshbyLogo className="size-5" />
                  <Label
                    htmlFor="ashby-api-key"
                    className="text-sm font-medium"
                  >
                    {t("ashbyKeyLabel")}
                  </Label>
                </div>
                <SecretInput
                  id="ashby-api-key"
                  value={ashbyApiKey}
                  onChange={(event) => setAshbyApiKey(event.target.value)}
                  placeholder={t("ashbyKeyPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t.rich("ashbyHelp", {
                    code: (chunks) => <code>{chunks}</code>,
                  })}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    stageProvider(() => stageAshbyImportAction({ jobId, apiKey: ashbyApiKey }))
                  }
                  disabled={!jobId || !ashbyApiKey.trim() || isPending}
                >
                  {isPending ? t("fetching") : t("importAshby")}
                </Button>
              </div>
            ) : null}

            {source === "lever" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <LeverLogo className="size-5" />
                  <Label
                    htmlFor="lever-api-key"
                    className="text-sm font-medium"
                  >
                    {t("leverKeyLabel")}
                  </Label>
                </div>
                <SecretInput
                  id="lever-api-key"
                  value={leverApiKey}
                  onChange={(event) => setLeverApiKey(event.target.value)}
                  placeholder={t("leverKeyPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t("leverHelp")}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    stageProvider(() => stageLeverImportAction({ jobId, apiKey: leverApiKey }))
                  }
                  disabled={!jobId || !leverApiKey.trim() || isPending}
                >
                  {isPending ? t("fetching") : t("importLever")}
                </Button>
              </div>
            ) : null}

            {source === "join" ? (
              <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
                <div className="flex items-center gap-2">
                  <JoinLogo className="size-5" />
                  <Label
                    htmlFor="join-api-token"
                    className="text-sm font-medium"
                  >
                    {t("joinTokenLabel")}
                  </Label>
                </div>
                <SecretInput
                  id="join-api-token"
                  value={joinApiToken}
                  onChange={(event) => setJoinApiToken(event.target.value)}
                  placeholder={t("joinTokenPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">
                  {t("joinHelp")}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    stageProvider(() => stageJoinImportAction({ jobId, apiToken: joinApiToken }))
                  }
                  disabled={!jobId || !joinApiToken.trim() || isPending}
                >
                  {isPending ? t("fetching") : t("importJoin")}
                </Button>
              </div>
            ) : null}

            {file ? (
              <>
                <div className={file.pandape ? "hidden" : "space-y-2"}>
                  <Label>{t("mapColumns")}</Label>
                  <div className="grid grid-cols-2 gap-3">
                    {IMPORT_FIELDS.map((field) => (
                      <div key={field.key} className="space-y-1.5">
                        <Label
                          htmlFor={`map-${field.key}`}
                          className="font-normal text-muted-foreground"
                        >
                          {tField(field.key)}
                          {field.key === "email" ? " *" : ""}
                        </Label>
                        <Select
                          value={
                            file.mapping[field.key]?.toString() ?? UNMAPPED
                          }
                          onValueChange={(value) =>
                            setMapping(field.key, value)
                          }
                        >
                          <SelectTrigger
                            id={`map-${field.key}`}
                            className="w-full"
                          >
                            <SelectValue placeholder={t("notMapped")} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={UNMAPPED}>{t("notMapped")}</SelectItem>
                            {file.headers.map((header, index) => (
                              <SelectItem key={index} value={index.toString()}>
                                {header || t("columnNumber", { number: index + 1 })}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ))}
                  </div>
                </div>
                {customFields.length > 0 ? (
                  <div className="space-y-2">
                    <Label>{t("mapCustomFields")}</Label>
                    <div className="grid grid-cols-2 gap-3">
                      {customFields.map((field) => (
                        <div key={field.key} className="space-y-1.5">
                          <Label
                            htmlFor={`map-cf-${field.key}`}
                            className="font-normal text-muted-foreground"
                          >
                            {field.label}
                          </Label>
                          <Select
                            value={file.customMapping[field.key]?.toString() ?? UNMAPPED}
                            onValueChange={(value) => setCustomMapping(field.key, value)}
                          >
                            <SelectTrigger id={`map-cf-${field.key}`} className="w-full">
                              <SelectValue placeholder={t("notMapped")} />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={UNMAPPED}>{t("notMapped")}</SelectItem>
                              {file.headers.map((header, index) => (
                                <SelectItem key={index} value={index.toString()}>
                                  {header || t("columnNumber", { number: index + 1 })}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
                {mappingError ? (
                  <p className="text-sm text-destructive">{mappingError}</p>
                ) : null}

                <div className="space-y-2">
                  <Label>{t("preview")}</Label>
                  <div className="max-h-64 overflow-auto rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          {IMPORT_FIELDS.filter(
                            (field) => field.key !== "fullName",
                          ).map((field) => (
                            <TableHead key={field.key}>{tField(field.key)}</TableHead>
                          ))}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {rowsToImport
                          .slice(0, PREVIEW_ROWS)
                          .map((row, index) => (
                            <TableRow key={index}>
                              {IMPORT_FIELDS.filter(
                                (field) => field.key !== "fullName",
                              ).map((field) => (
                                <TableCell
                                  key={field.key}
                                  className="text-muted-foreground"
                                >
                                  {row.values[
                                    field.key as Exclude<
                                      ImportFieldKey,
                                      "fullName"
                                    >
                                  ] || t("notProvided")}
                                </TableCell>
                              ))}
                            </TableRow>
                          ))}
                      </TableBody>
                    </Table>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {rowsToImport.length > PREVIEW_ROWS
                      ? t("previewSummaryTruncated", {
                          total: rowsToImport.length,
                          ready: validRowCount,
                          shown: PREVIEW_ROWS,
                        })
                      : t("previewSummary", {
                          total: rowsToImport.length,
                          ready: validRowCount,
                        })}
                  </p>
                </div>
              </>
            ) : null}
          </div>
        )}
      </DrawerLayout>
    </Sheet>
  );
}
