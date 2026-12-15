"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  PencilIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { IconTile } from "@/features/workspaces/settings-ui";
import { toast } from "@/lib/notification-island/toast";

import {
  createCustomFieldAction,
  reorderCustomFieldsAction,
  setCustomFieldArchivedAction,
  updateCustomFieldAction,
} from "./actions";
import {
  CUSTOM_FIELD_HELP_MAX,
  CUSTOM_FIELD_LABEL_MAX,
  CUSTOM_FIELD_OPTION_LABEL_MAX,
  CUSTOM_FIELD_TYPES,
  MAX_CUSTOM_FIELD_OPTIONS,
  customFieldKeyFromLabel,
  isSelectType,
  type CustomFieldDefinitionView,
  type CustomFieldEntity,
  type CustomFieldType,
} from "./shared";

type Draft = {
  id: string | null;
  entity: CustomFieldEntity;
  label: string;
  key: string;
  keyEdited: boolean;
  type: CustomFieldType;
  options: { id?: string; label: string }[];
  helpText: string;
  required: boolean;
  isPublic: boolean;
};

function emptyDraft(entity: CustomFieldEntity): Draft {
  return {
    id: null,
    entity,
    label: "",
    key: "",
    keyEdited: false,
    type: "text",
    options: [{ label: "" }, { label: "" }],
    helpText: "",
    required: false,
    isPublic: false,
  };
}

/**
 * Settings → Hiring: the workspace's custom fields on candidates and jobs.
 * Key and type are fixed once a field exists; archiving hides a field from
 * forms while its stored values stay readable.
 */
export function CustomFieldsCard({
  definitions,
}: {
  definitions: CustomFieldDefinitionView[];
}) {
  const t = useTranslations("features.customFields.settings");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [entity, setEntity] = useState<CustomFieldEntity>("candidate");
  const [draft, setDraft] = useState<Draft | null>(null);

  const fields = definitions
    .filter((definition) => definition.entity === entity)
    .sort((a, b) => a.position - b.position);

  function run(
    action: () => Promise<{ ok: boolean; error?: string }>,
    success: string,
    after?: () => void,
  ) {
    startTransition(async () => {
      try {
        const result = await action();
        if (!result.ok) {
          toast.error(result.error ?? t("couldNotSave"));
          return;
        }
        toast.success(success);
        after?.();
        router.refresh();
      } catch {
        toast.error(t("couldNotSave"));
      }
    });
  }

  function move(index: number, delta: number) {
    const ids = fields.map((field) => field.id);
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    run(() => reorderCustomFieldsAction(entity, ids), t("reordered"));
  }

  function save() {
    if (!draft) return;
    const options = isSelectType(draft.type)
      ? draft.options.filter((option) => option.label.trim())
      : undefined;
    const common = {
      label: draft.label,
      helpText: draft.helpText,
      required: draft.required,
      isPublic: draft.entity === "job" ? draft.isPublic : false,
      options,
    };
    if (draft.id) {
      const id = draft.id;
      run(() => updateCustomFieldAction(id, common), t("fieldUpdated"), () => setDraft(null));
    } else {
      run(
        () =>
          createCustomFieldAction({
            ...common,
            entity: draft.entity,
            type: draft.type,
            key: draft.key || undefined,
          }),
        t("fieldAdded"),
        () => setDraft(null),
      );
    }
  }

  return (
    <Card className="gap-0 p-0">
      <div className="flex items-start justify-between gap-4 px-5 pt-5 pb-3">
        <div className="flex min-w-0 items-start gap-4">
          <IconTile icon={SlidersHorizontalIcon} />
          <div className="min-w-0">
            <h2 className="text-title font-semibold tracking-[-0.01em] text-near-ink">{t("title")}</h2>
            <p className="mt-0.5 text-small text-soft-ink">{t("description")}</p>
          </div>
        </div>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => setDraft(emptyDraft(entity))}>
          <PlusIcon />
          {t("addField")}
        </Button>
      </div>

      <div className="px-5 pb-3">
        <SegmentedControl
          aria-label={t("entityLabel")}
          value={entity}
          onValueChange={setEntity}
          options={[
            { value: "candidate", label: t("candidateFields") },
            { value: "job", label: t("jobFields") },
          ]}
        />
      </div>

      <ul className="divide-y divide-hairline border-t border-hairline">
        {fields.length === 0 ? (
          <li className="px-5 py-4 text-small text-soft-ink">
            {entity === "candidate" ? t("emptyCandidate") : t("emptyJob")}
          </li>
        ) : null}
        {fields.map((field, index) => (
          <li
            key={field.id}
            className="group flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 hover:bg-card-inset/60"
          >
            <div className="min-w-0 flex-1">
              <p className={field.archived ? "truncate text-body text-soft-ink" : "truncate text-body text-near-ink"}>
                {field.label}
              </p>
              <p className="truncate text-small text-soft-ink">
                {t(`types.${field.type}`)} · <code className="font-mono">{field.key}</code>
              </p>
            </div>
            {field.required ? <StatusPill size="sm" tone="neutral">{t("required")}</StatusPill> : null}
            {field.isPublic ? <StatusPill size="sm" tone="neutral">{t("public")}</StatusPill> : null}
            {field.archived ? <StatusPill size="sm" tone="neutral">{t("archived")}</StatusPill> : null}
            <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
              <RowAction
                label={t("moveUpSr", { label: field.label })}
                tooltip={t("moveUp")}
                disabled={pending || index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUpIcon />
              </RowAction>
              <RowAction
                label={t("moveDownSr", { label: field.label })}
                tooltip={t("moveDown")}
                disabled={pending || index === fields.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDownIcon />
              </RowAction>
              {!field.archived ? (
                <RowAction
                  label={t("editSr", { label: field.label })}
                  tooltip={t("edit")}
                  disabled={pending}
                  onClick={() =>
                    setDraft({
                      id: field.id,
                      entity: field.entity,
                      label: field.label,
                      key: field.key,
                      keyEdited: true,
                      type: field.type,
                      options: field.options.map((option) => ({ ...option })),
                      helpText: field.helpText ?? "",
                      required: field.required,
                      isPublic: field.isPublic,
                    })
                  }
                >
                  <PencilIcon />
                </RowAction>
              ) : null}
              <RowAction
                label={
                  field.archived
                    ? t("restoreSr", { label: field.label })
                    : t("archiveSr", { label: field.label })
                }
                tooltip={field.archived ? t("restore") : t("archive")}
                disabled={pending}
                onClick={() =>
                  run(
                    () => setCustomFieldArchivedAction(field.id, !field.archived),
                    field.archived ? t("fieldRestored") : t("fieldArchived"),
                  )
                }
              >
                {field.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
              </RowAction>
            </div>
          </li>
        ))}
      </ul>

      <Dialog open={draft !== null} onOpenChange={(open) => (open ? null : setDraft(null))}>
        {draft ? (
          <DialogContent size="md">
            <DialogHeader>
              <DialogTitle>{draft.id ? t("editTitle") : t("addTitle")}</DialogTitle>
              <DialogDescription>
                {draft.entity === "candidate" ? t("addCandidateDescription") : t("addJobDescription")}
              </DialogDescription>
            </DialogHeader>
            <form
              id="custom-field-form"
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="custom-field-label">{t("label")}</Label>
                <Input
                  id="custom-field-label"
                  value={draft.label}
                  maxLength={CUSTOM_FIELD_LABEL_MAX}
                  autoFocus
                  onChange={(event) => {
                    const label = event.target.value;
                    setDraft((current) =>
                      current
                        ? {
                            ...current,
                            label,
                            key: current.keyEdited ? current.key : customFieldKeyFromLabel(label),
                          }
                        : current,
                    );
                  }}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="custom-field-type">{t("type")}</Label>
                  <Select
                    value={draft.type}
                    disabled={draft.id !== null}
                    onValueChange={(type) =>
                      setDraft((current) => (current ? { ...current, type: type as CustomFieldType } : current))
                    }
                  >
                    <SelectTrigger id="custom-field-type" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CUSTOM_FIELD_TYPES.map((type) => (
                        <SelectItem key={type} value={type}>
                          {t(`types.${type}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="custom-field-key">{t("key")}</Label>
                  <Input
                    id="custom-field-key"
                    value={draft.key}
                    disabled={draft.id !== null}
                    maxLength={40}
                    className="font-mono"
                    aria-describedby="custom-field-key-help"
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, key: event.target.value, keyEdited: true } : current,
                      )
                    }
                  />
                </div>
              </div>
              <p id="custom-field-key-help" className="-mt-2 text-small text-soft-ink">
                {t("keyHelp")}
              </p>

              {isSelectType(draft.type) ? (
                <div className="space-y-2">
                  <Label>{t("options")}</Label>
                  {draft.options.map((option, index) => (
                    <div key={option.id ?? `new-${index}`} className="flex items-center gap-2">
                      <Input
                        aria-label={t("optionSr", { index: index + 1 })}
                        value={option.label}
                        maxLength={CUSTOM_FIELD_OPTION_LABEL_MAX}
                        onChange={(event) =>
                          setDraft((current) =>
                            current
                              ? {
                                  ...current,
                                  options: current.options.map((item, itemIndex) =>
                                    itemIndex === index ? { ...item, label: event.target.value } : item,
                                  ),
                                }
                              : current,
                          )
                        }
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("removeOptionSr", { index: index + 1 })}
                        onClick={() =>
                          setDraft((current) =>
                            current
                              ? { ...current, options: current.options.filter((_, itemIndex) => itemIndex !== index) }
                              : current,
                          )
                        }
                      >
                        <XIcon />
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={draft.options.length >= MAX_CUSTOM_FIELD_OPTIONS}
                    onClick={() =>
                      setDraft((current) =>
                        current ? { ...current, options: [...current.options, { label: "" }] } : current,
                      )
                    }
                  >
                    <PlusIcon />
                    {t("addOption")}
                  </Button>
                  {draft.id ? <p className="text-small text-soft-ink">{t("optionsHelp")}</p> : null}
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="custom-field-help">{t("helpText")}</Label>
                <Input
                  id="custom-field-help"
                  value={draft.helpText}
                  maxLength={CUSTOM_FIELD_HELP_MAX}
                  onChange={(event) =>
                    setDraft((current) => (current ? { ...current, helpText: event.target.value } : current))
                  }
                />
              </div>

              <div className="flex items-start justify-between gap-4">
                <div>
                  <Label htmlFor="custom-field-required">{t("requiredLabel")}</Label>
                  <p className="text-small text-soft-ink">{t("requiredHelp")}</p>
                </div>
                <Switch
                  id="custom-field-required"
                  checked={draft.required}
                  onCheckedChange={(required) =>
                    setDraft((current) => (current ? { ...current, required } : current))
                  }
                />
              </div>
              {draft.entity === "job" ? (
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <Label htmlFor="custom-field-public">{t("publicLabel")}</Label>
                    <p className="text-small text-soft-ink">{t("publicHelp")}</p>
                  </div>
                  <Switch
                    id="custom-field-public"
                    checked={draft.isPublic}
                    onCheckedChange={(isPublic) =>
                      setDraft((current) => (current ? { ...current, isPublic } : current))
                    }
                  />
                </div>
              ) : null}
            </form>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={pending} onClick={() => setDraft(null)}>
                {t("cancel")}
              </Button>
              <Button type="submit" form="custom-field-form" disabled={pending || !draft.label.trim()}>
                {draft.id ? t("save") : t("addField")}
              </Button>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </Card>
  );
}

/** Icon-only row action with an accessible name and a tooltip. */
function RowAction({
  label,
  tooltip,
  disabled,
  onClick,
  children,
}: {
  label: string;
  tooltip: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={disabled ? 0 : -1} className="inline-flex">
          <Button type="button" size="icon-sm" variant="ghost" aria-label={label} disabled={disabled} onClick={onClick}>
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
