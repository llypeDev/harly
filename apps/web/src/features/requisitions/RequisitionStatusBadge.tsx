"use client";

import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";

import type { RequisitionStatus } from "./shared";

const VARIANT: Record<RequisitionStatus, "neutral" | "info" | "success" | "danger" | "warning"> = {
  draft: "neutral",
  pending_approval: "warning",
  approved: "success",
  rejected: "danger",
  cancelled: "neutral",
  filled: "info",
};

export function RequisitionStatusBadge({ status }: { status: RequisitionStatus }) {
  const t = useTranslations("features.requisitions.status");
  return <Badge variant={VARIANT[status]}>{t(status)}</Badge>;
}
