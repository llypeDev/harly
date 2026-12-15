"use client";

import { useTranslations } from "next-intl";

import {
  customFieldValueText,
  sanitizeStoredValues,
  type CustomFieldDefinitionView,
} from "./shared";

/**
 * Read-only list of a record's custom field values, in the configured order.
 * Fields without a value are left out; archived fields still show their stored
 * value, marked as archived. Renders nothing when there is nothing to show.
 */
export function CustomFieldValuesList({
  definitions,
  values,
  className,
}: {
  definitions: CustomFieldDefinitionView[];
  values: unknown;
  className?: string;
}) {
  const t = useTranslations("features.customFields.values");
  const stored = sanitizeStoredValues(values);
  const rows = [...definitions]
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.position - b.position)
    .map((definition) => ({
      definition,
      text: customFieldValueText(definition, stored[definition.key], {
        yes: t("yes"),
        no: t("no"),
      }),
    }))
    .filter((row) => row.text !== "");
  if (rows.length === 0) return null;

  return (
    <dl className={className ?? "grid gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,10rem)_1fr]"}>
      {rows.map(({ definition, text }) => (
        <div key={definition.id} className="contents">
          <dt className="text-small text-soft-ink">
            {definition.label}
            {definition.archived ? <span className="sr-only"> {t("archived")}</span> : null}
          </dt>
          <dd className="min-w-0 text-body break-words whitespace-pre-line text-near-ink">
            {definition.type === "url" ? (
              <a href={text} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2">
                {text}
              </a>
            ) : (
              text
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
