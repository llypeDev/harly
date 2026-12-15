import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { listWorkspaceDepartments } from "@/features/jobs/data";
import { RequisitionActions } from "@/features/requisitions/RequisitionActions";
import { RequisitionStatusBadge } from "@/features/requisitions/RequisitionStatusBadge";
import {
  getRequisition,
  listEligibleRequisitionApprovers,
  listRequisitionHiringManagers,
  sessionRequisitionActor,
} from "@/features/requisitions/service";
import {
  canCancelRequisition,
  canCreateJobFromRequisition,
  canEditRequisition,
  canManageRequisition,
  canSubmitRequisition,
} from "@/features/requisitions/shared";
import { requirePagePermission } from "@/features/workspaces/permissions-server";

export const dynamic = "force-dynamic";

type RequisitionPageProps = { params: Promise<{ requisitionId: string }> };

/** One requisition: what was asked for, where it stands, and who decided what. */
export default async function RequisitionPage({ params }: RequisitionPageProps) {
  await requirePagePermission("requisitions:view");
  const { requisitionId } = await params;
  const actor = await sessionRequisitionActor();
  const result = await getRequisition(actor, requisitionId);
  if (!result.ok) notFound();
  const { detail } = result;
  const { requisition } = detail;

  const t = await getTranslations("features.requisitions.detail");
  const tReason = await getTranslations("features.requisitions.reasons");
  const tEmployment = await getTranslations("features.requisitions.employmentTypes");
  const tWorkplace = await getTranslations("features.requisitions.workplaceTypes");
  const tPeriod = await getTranslations("features.requisitions.salaryPeriods");
  const tRound = await getTranslations("features.requisitions.rounds");
  const format = await getFormatter();

  const has = (permission: (typeof actor.permissions)[number]) => actor.permissions.includes(permission);
  const manage = has("requisitions:request") && canManageRequisition(actor, requisition);
  const flags = {
    canEdit: manage && canEditRequisition(requisition.status),
    canSubmit: manage && canSubmitRequisition(requisition.status),
    canWithdraw: manage && Boolean(detail.pending),
    canReassign: manage && Boolean(detail.pending),
    canDecide: has("requisitions:approve") && detail.pending?.approver.id === actor.userId,
    canCancel: manage && canCancelRequisition(requisition.status) && !detail.job,
    canCreateJob: has("jobs:create") && canCreateJobFromRequisition(requisition.status) && !detail.job,
  };
  const [approvers, managers, departments] = await Promise.all([
    flags.canSubmit || flags.canReassign
      ? listEligibleRequisitionApprovers(actor.workspaceId, requisition)
      : [],
    flags.canEdit ? listRequisitionHiringManagers(actor.workspaceId) : [],
    flags.canEdit ? listWorkspaceDepartments() : [],
  ]);

  const salary =
    requisition.salaryMin !== null || requisition.salaryMax !== null
      ? [
          [requisition.salaryMin, requisition.salaryMax]
            .filter((value): value is number => value !== null)
            .map((value) => format.number(value))
            .join(" – "),
          requisition.currency ?? "",
          requisition.salaryPeriod ? `(${tPeriod(requisition.salaryPeriod as "annual" | "monthly" | "hourly")})` : "",
        ]
          .filter(Boolean)
          .join(" ")
      : null;

  const facts: Array<[string, string | null]> = [
    [t("department"), requisition.department],
    [t("location"), requisition.location],
    [t("region"), requisition.region],
    [t("employmentType"), tEmployment(requisition.employmentType)],
    [t("workplaceType"), tWorkplace(requisition.workplaceType)],
    [t("openings"), String(requisition.openings)],
    [t("salary"), salary],
    [
      t("targetStartDate"),
      requisition.targetStartDate
        ? format.dateTime(new Date(`${requisition.targetStartDate}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })
        : null,
    ],
    [t("reason"), tReason(requisition.reason)],
    [t("hiringManager"), detail.hiringManager?.name ?? null],
    [t("requestedBy"), detail.requestedBy.name],
    [t("created"), format.dateTime(requisition.createdAt, { dateStyle: "medium" })],
  ];

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <Link href={"/dashboard/requisitions" as Route} className="text-xs text-soft-ink hover:underline">
          {t("back")}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs tabular-nums text-soft-ink">{detail.reference}</p>
            <h1 className="font-display text-page text-near-ink">{requisition.title}</h1>
            <RequisitionStatusBadge status={requisition.status} />
          </div>
          <RequisitionActions
            requisitionId={requisition.id}
            flags={flags}
            approvers={approvers.map((person) => ({ userId: person.userId, name: person.name, email: person.email }))}
            hiringManagers={managers}
            departments={departments}
            formValues={{
              title: requisition.title,
              department: requisition.department ?? "",
              location: requisition.location ?? "",
              region: requisition.region ?? "",
              employmentType: requisition.employmentType,
              workplaceType: requisition.workplaceType,
              openings: String(requisition.openings),
              salaryMin: requisition.salaryMin === null ? "" : String(requisition.salaryMin),
              salaryMax: requisition.salaryMax === null ? "" : String(requisition.salaryMax),
              currency: requisition.currency ?? "",
              salaryPeriod: requisition.salaryPeriod ?? "",
              targetStartDate: requisition.targetStartDate ?? "",
              reason: requisition.reason,
              justification: requisition.justification ?? "",
              hiringManagerId: requisition.hiringManagerId ?? "",
            }}
          />
        </div>
      </div>

      {detail.job ? (
        <Card className="py-4">
          <CardContent className="flex flex-wrap items-center justify-between gap-2 px-4 text-sm">
            <span className="text-soft-ink">{t("jobCreated")}</span>
            <Link href={`/dashboard/jobs/${detail.job.id}` as Route} className="font-medium text-near-ink hover:underline">
              {detail.job.title}
            </Link>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>{t("details")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              {facts.map(([label, value]) => (
                <div key={label} className="space-y-0.5">
                  <dt className="text-xs text-soft-ink">{label}</dt>
                  <dd className="text-sm text-near-ink">{value ?? "—"}</dd>
                </div>
              ))}
            </dl>
            {requisition.justification ? (
              <div className="space-y-1">
                <p className="text-xs text-soft-ink">{t("justification")}</p>
                <p className="whitespace-pre-wrap text-sm text-near-ink">{requisition.justification}</p>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("approvalHistory")}</CardTitle>
          </CardHeader>
          <CardContent>
            {detail.rounds.length === 0 ? (
              <p className="text-sm text-soft-ink">{t("noApprovals")}</p>
            ) : (
              <ol className="space-y-4">
                {[...detail.rounds].reverse().map((round) => (
                  <li key={round.id} className="space-y-1 border-l-2 border-mist-border pl-3">
                    <p className="text-sm font-medium text-near-ink">
                      {tRound(round.status, {
                        approver: round.approver.name,
                        decidedBy: round.decidedBy?.name ?? round.approver.name,
                      })}
                    </p>
                    <p className="text-xs text-soft-ink">
                      {tRound("requested", {
                        requester: round.requester.name,
                        date: format.dateTime(round.requestedAt, { dateStyle: "medium", timeStyle: "short" }),
                      })}
                    </p>
                    {round.decidedAt ? (
                      <p className="text-xs text-soft-ink">
                        {tRound("decided", {
                          date: format.dateTime(round.decidedAt, { dateStyle: "medium", timeStyle: "short" }),
                        })}
                      </p>
                    ) : null}
                    {round.comment ? (
                      <p className="whitespace-pre-wrap rounded-[var(--radius-md)] bg-card-inset px-2.5 py-1.5 text-sm text-near-ink">
                        {round.comment}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
