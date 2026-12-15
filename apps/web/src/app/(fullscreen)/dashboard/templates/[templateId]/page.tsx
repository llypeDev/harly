import { notFound } from "next/navigation";

import { getEmailTemplate } from "@/features/email-templates/data";
import { TemplateEditorPage } from "@/features/email-templates/TemplateEditorPage";
import { SYSTEM_TEMPLATE_TYPES, type TemplateType } from "@/features/email-templates/shared";
import { requirePagePermission } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

/** `?type=` preselects an automatic message type for a new template (linked from Settings → Email & messages → Messages). */
function initialTypeFrom(value: string | string[] | undefined): TemplateType | undefined {
  return typeof value === "string" && (SYSTEM_TEMPLATE_TYPES as readonly string[]).includes(value)
    ? (value as TemplateType)
    : undefined;
}

export default async function TemplateEditorRoute({
  params,
  searchParams,
}: {
  params: Promise<{ templateId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ templateId }, query, workspace] = await Promise.all([
    params,
    searchParams,
    requirePagePermission("templates:manage"),
  ]);
  const template = templateId === "new" ? null : await getEmailTemplate(templateId);
  if (templateId !== "new" && !template) notFound();
  return (
    <TemplateEditorPage
      template={template}
      workspaceName={workspace.organization.name}
      initialType={templateId === "new" ? initialTypeFrom(query.type) : undefined}
    />
  );
}
