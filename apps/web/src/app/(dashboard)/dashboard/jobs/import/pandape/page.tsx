import { getTranslations } from "next-intl/server";

import { PandapeJobsImport } from "@/features/pandape/PandapeJobsImport";
import { requirePagePermission } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

/** Pandapé migration: processes and their stages become Harly jobs. */
export default async function PandapeImportPage() {
  await requirePagePermission("jobs:create");
  const t = await getTranslations("features.pandape.page");
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-page text-near-ink">{t("title")}</h1>
        <p className="max-w-3xl text-sm text-soft-ink">{t("subtitle")}</p>
      </div>
      <PandapeJobsImport />
    </div>
  );
}
