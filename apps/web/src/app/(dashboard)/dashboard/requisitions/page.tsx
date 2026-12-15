import Link from "next/link";
import type { Route } from "next";
import { ClipboardList } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { listWorkspaceDepartments } from "@/features/jobs/data";
import { NewRequisitionButton } from "@/features/requisitions/NewRequisitionButton";
import { RequisitionStatusBadge } from "@/features/requisitions/RequisitionStatusBadge";
import {
  listRequisitionHiringManagers,
  listRequisitions,
  sessionRequisitionActor,
} from "@/features/requisitions/service";
import { REQUISITION_STATUSES, type RequisitionStatus } from "@/features/requisitions/shared";
import { requirePagePermission } from "@/features/workspaces/permissions-server";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

type RequisitionsPageProps = {
  searchParams: Promise<{ status?: string; view?: string }>;
};

/** Requisitions: headcount requests and where each one stands. */
export default async function RequisitionsPage({ searchParams }: RequisitionsPageProps) {
  await requirePagePermission("requisitions:view");
  const t = await getTranslations("features.requisitions.list");
  const tStatus = await getTranslations("features.requisitions.status");
  const format = await getFormatter();
  const query = await searchParams;
  const status = (REQUISITION_STATUSES as readonly string[]).includes(query.status ?? "")
    ? (query.status as RequisitionStatus)
    : undefined;
  const awaitingMe = query.view === "awaiting";

  const actor = await sessionRequisitionActor();
  const canRequest = actor.permissions.includes("requisitions:request");
  const canApprove = actor.permissions.includes("requisitions:approve");
  const [result, awaiting, managers, departments] = await Promise.all([
    listRequisitions(actor, { status, awaitingMe, limit: 200 }),
    canApprove ? listRequisitions(actor, { awaitingMe: true, limit: 1 }) : null,
    canRequest ? listRequisitionHiringManagers(actor.workspaceId) : [],
    canRequest ? listWorkspaceDepartments() : [],
  ]);
  const list = result.ok ? result : { items: [], total: 0, counts: null };
  const counts = list.counts;
  const allCount = counts ? Object.values(counts).reduce((sum, value) => sum + value, 0) : 0;

  const tabs: Array<{ key: string; label: string; count: number; to: Route; active: boolean }> = [
    { key: "all", label: tStatus("all"), count: allCount, to: "/dashboard/requisitions" as Route, active: !status && !awaitingMe },
    ...(canApprove && awaiting?.ok
      ? [{ key: "awaiting", label: t("awaitingMe"), count: awaiting.total, to: "/dashboard/requisitions?view=awaiting" as Route, active: awaitingMe }]
      : []),
    ...REQUISITION_STATUSES.map((key) => ({
      key,
      label: tStatus(key),
      count: counts?.[key] ?? 0,
      to: `/dashboard/requisitions?status=${key}` as Route,
      active: status === key && !awaitingMe,
    })),
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-page text-near-ink">{t("title")}</h1>
          <p className="text-sm text-soft-ink">{t("subtitle")}</p>
        </div>
        {canRequest ? (
          <NewRequisitionButton
            hiringManagers={managers}
            departments={departments}
          />
        ) : null}
      </div>

      <nav aria-label={t("views")} className="scrollbar-hide flex items-center gap-1.5 overflow-x-auto pb-1">
        {tabs.map((tab) => (
          <Link
            key={tab.key}
            href={tab.to}
            aria-current={tab.active ? "page" : undefined}
            className={cn(
              "flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
              tab.active ? "bg-near-ink text-pure-snow" : "bg-soft-kraft text-soft-ink hover:bg-row-wash hover:text-near-ink",
            )}
          >
            {tab.label}
            <span className="tabular-nums opacity-70">{tab.count}</span>
          </Link>
        ))}
      </nav>

      {list.items.length > 0 ? (
        <div className="overflow-x-auto rounded-[var(--radius-lg)] border border-mist-border bg-card">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-soft-ink">
              <tr className="border-b border-mist-border">
                <th className="px-4 py-2.5 font-medium">{t("columns.requisition")}</th>
                <th className="px-4 py-2.5 font-medium">{t("columns.department")}</th>
                <th className="px-4 py-2.5 text-right font-medium">{t("columns.openings")}</th>
                <th className="px-4 py-2.5 font-medium">{t("columns.status")}</th>
                <th className="px-4 py-2.5 font-medium">{t("columns.requestedBy")}</th>
                <th className="px-4 py-2.5 font-medium">{t("columns.approver")}</th>
                <th className="px-4 py-2.5 font-medium">{t("columns.updated")}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((item) => (
                <tr key={item.id} className="border-b border-mist-border last:border-0 hover:bg-row-wash">
                  <td className="px-4 py-3">
                    <Link href={`/dashboard/requisitions/${item.id}` as Route} className="font-medium text-near-ink hover:underline">
                      {item.title}
                    </Link>
                    <p className="text-xs text-soft-ink tabular-nums">{item.reference}</p>
                  </td>
                  <td className="px-4 py-3 text-soft-ink">{item.department ?? "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{item.openings}</td>
                  <td className="px-4 py-3">
                    <RequisitionStatusBadge status={item.status} />
                  </td>
                  <td className="px-4 py-3 text-soft-ink">{item.requestedBy.name}</td>
                  <td className="px-4 py-3 text-soft-ink">{item.approver?.name ?? "—"}</td>
                  <td className="px-4 py-3 text-soft-ink">{format.dateTime(item.updatedAt, { dateStyle: "medium" })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          icon={ClipboardList}
          title={status || awaitingMe ? t("emptyFilteredTitle") : t("emptyTitle")}
          description={status || awaitingMe ? t("emptyFilteredDescription") : t("emptyDescription")}
        />
      )}
    </div>
  );
}
