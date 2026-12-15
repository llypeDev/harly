"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import { getCustomFieldFormDefinitionsAction } from "./actions";
import {
  activeDefinitions,
  CUSTOM_FIELD_LONG_TEXT_MAX,
  CUSTOM_FIELD_TEXT_MAX,
  CUSTOM_FIELD_URL_MAX,
  type CustomFieldDefinitionView,
  type CustomFieldEntity,
  type CustomFieldValue,
  type CustomFieldValues,
} from "./shared";

const NONE = "__none__";

/**
 * Inputs for the workspace's active custom fields on a candidate or job form.
 *
 * Without `definitions` it loads them itself (drawers that open on demand).
 * The current values are mirrored into a hidden `name` input as JSON, so plain
 * form submissions carry them, and reported through `onChange` for forms that
 * call a server action directly. Renders nothing when there are no fields.
 */
export function CustomFieldInputs({
  entity,
  definitions: provided,
  initialValues,
  name = "customFields",
  onChange,
  idPrefix = "custom-field",
  disabled,
  showTitle = true,
}: {
  entity: CustomFieldEntity;
  definitions?: CustomFieldDefinitionView[];
  initialValues?: CustomFieldValues | null;
  name?: string;
  onChange?: (values: CustomFieldValues) => void;
  idPrefix?: string;
  disabled?: boolean;
  /** Off when the surrounding section already says "Custom fields". */
  showTitle?: boolean;
}) {
  const t = useTranslations("features.customFields.inputs");
  const [loaded, setLoaded] = useState<CustomFieldDefinitionView[] | null>(null);
  const [values, setValues] = useState<CustomFieldValues>(() => ({ ...(initialValues ?? {}) }));

  useEffect(() => {
    if (provided) return;
    let cancelled = false;
    getCustomFieldFormDefinitionsAction(entity)
      .then((definitions) => {
        if (!cancelled) setLoaded(definitions);
      })
      .catch(() => {
        if (!cancelled) setLoaded([]);
      });
    return () => {
      cancelled = true;
    };
  }, [entity, provided]);

  const fields = activeDefinitions(provided ?? loaded ?? [], entity);
  if (fields.length === 0) return null;

  function set(key: string, value: CustomFieldValue | null) {
    const next = { ...values };
    if (value === null || value === "" || (Array.isArray(value) && value.length === 0)) {
      delete next[key];
    } else {
      next[key] = value;
    }
    setValues(next);
    onChange?.(next);
  }

  // Only active fields are submitted; archived values stay as stored.
  const submitted = Object.fromEntries(
    fields.map((field) => [field.key, values[field.key] ?? null]),
  );

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className={showTitle ? "mb-2 text-small font-medium text-near-ink" : "sr-only"}>
        {t("title")}
      </legend>
      <input type="hidden" name={name} value={JSON.stringify(submitted)} />
      {fields.map((field) => {
        const id = `${idPrefix}-${field.key}`;
        const value = values[field.key];
        const label = (
          <Label htmlFor={id}>
            {field.label}
            {field.required ? <span className="text-soft-ink"> {t("requiredMark")}</span> : null}
          </Label>
        );
        const help = field.helpText ? (
          <p id={`${id}-help`} className="text-small text-soft-ink">
            {field.helpText}
          </p>
        ) : null;
        const describedBy = field.helpText ? `${id}-help` : undefined;

        switch (field.type) {
          case "long_text":
            return (
              <div key={field.key} className="space-y-1.5">
                {label}
                <Textarea
                  id={id}
                  rows={3}
                  maxLength={CUSTOM_FIELD_LONG_TEXT_MAX}
                  value={typeof value === "string" ? value : ""}
                  aria-describedby={describedBy}
                  onChange={(event) => set(field.key, event.target.value)}
                />
                {help}
              </div>
            );
          case "select":
            return (
              <div key={field.key} className="space-y-1.5">
                {label}
                <Select
                  value={typeof value === "string" ? value : NONE}
                  onValueChange={(next) => set(field.key, next === NONE ? null : next)}
                >
                  <SelectTrigger id={id} aria-describedby={describedBy} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t("noValue")}</SelectItem>
                    {field.options.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {help}
              </div>
            );
          case "multi_select": {
            const selected = Array.isArray(value) ? value : [];
            return (
              <div key={field.key} className="space-y-1.5" role="group" aria-labelledby={`${id}-label`}>
                <p id={`${id}-label`} className="text-small font-medium text-near-ink">
                  {field.label}
                  {field.required ? <span className="text-soft-ink"> {t("requiredMark")}</span> : null}
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {field.options.map((option) => {
                    const optionId = `${id}-${option.id}`;
                    return (
                      <div key={option.id} className="flex items-center gap-2">
                        <Checkbox
                          id={optionId}
                          checked={selected.includes(option.id)}
                          onCheckedChange={(checked) =>
                            set(
                              field.key,
                              checked === true
                                ? [...selected, option.id]
                                : selected.filter((item) => item !== option.id),
                            )
                          }
                        />
                        <Label htmlFor={optionId} className="font-normal">
                          {option.label}
                        </Label>
                      </div>
                    );
                  })}
                </div>
                {help}
              </div>
            );
          }
          case "checkbox":
            return (
              <div key={field.key} className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={id}
                    checked={value === true}
                    aria-describedby={describedBy}
                    onCheckedChange={(checked) => set(field.key, checked === true)}
                  />
                  {label}
                </div>
                {help}
              </div>
            );
          default:
            return (
              <div key={field.key} className="space-y-1.5">
                {label}
                <Input
                  id={id}
                  type={
                    field.type === "number"
                      ? "number"
                      : field.type === "date"
                        ? "date"
                        : field.type === "url"
                          ? "url"
                          : "text"
                  }
                  step={field.type === "number" ? "any" : undefined}
                  maxLength={
                    field.type === "url"
                      ? CUSTOM_FIELD_URL_MAX
                      : field.type === "text"
                        ? CUSTOM_FIELD_TEXT_MAX
                        : undefined
                  }
                  placeholder={field.type === "url" ? "https://…" : undefined}
                  value={value === undefined || Array.isArray(value) ? "" : String(value)}
                  aria-describedby={describedBy}
                  // Numbers are kept as typed; the server turns them into numbers.
                  onChange={(event) => set(field.key, event.target.value)}
                />
                {help}
              </div>
            );
        }
      })}
    </fieldset>
  );
}
