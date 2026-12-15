"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/notification-island/toast";

import { createRequisitionAction, updateRequisitionAction } from "./actions";
import {
  REQUISITION_EMPLOYMENT_TYPES,
  REQUISITION_REASONS,
  REQUISITION_SALARY_PERIODS,
  REQUISITION_WORKPLACE_TYPES,
} from "./shared";

export type RequisitionFormValues = {
  title: string;
  department: string;
  location: string;
  region: string;
  employmentType: (typeof REQUISITION_EMPLOYMENT_TYPES)[number];
  workplaceType: (typeof REQUISITION_WORKPLACE_TYPES)[number];
  openings: string;
  salaryMin: string;
  salaryMax: string;
  currency: string;
  salaryPeriod: string;
  targetStartDate: string;
  reason: (typeof REQUISITION_REASONS)[number];
  justification: string;
  hiringManagerId: string;
};

export const EMPTY_REQUISITION_FORM: RequisitionFormValues = {
  title: "",
  department: "",
  location: "",
  region: "",
  employmentType: "full_time",
  workplaceType: "onsite",
  openings: "1",
  salaryMin: "",
  salaryMax: "",
  currency: "",
  salaryPeriod: "",
  targetStartDate: "",
  reason: "new_role",
  justification: "",
  hiringManagerId: "",
};

const NONE = "__none__";

/** Create or edit a requisition. Editing is possible while it is a draft or rejected. */
export function RequisitionFormDialog({
  open,
  onOpenChange,
  requisitionId,
  initial,
  hiringManagers,
  departments,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Set when editing. */
  requisitionId?: string;
  initial?: RequisitionFormValues;
  hiringManagers: Array<{ userId: string; name: string }>;
  departments: string[];
}) {
  const t = useTranslations("features.requisitions.form");
  const tReason = useTranslations("features.requisitions.reasons");
  const tEmployment = useTranslations("features.requisitions.employmentTypes");
  const tWorkplace = useTranslations("features.requisitions.workplaceTypes");
  const tPeriod = useTranslations("features.requisitions.salaryPeriods");
  const router = useRouter();
  const ids = useId();
  const [values, setValues] = useState<RequisitionFormValues>(initial ?? EMPTY_REQUISITION_FORM);
  const [busy, startTransition] = useTransition();
  const set = <K extends keyof RequisitionFormValues>(key: K, value: RequisitionFormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const payload = {
      title: values.title,
      department: values.department,
      location: values.location,
      region: values.region,
      employmentType: values.employmentType,
      workplaceType: values.workplaceType,
      openings: values.openings,
      salaryMin: values.salaryMin,
      salaryMax: values.salaryMax,
      currency: values.currency,
      salaryPeriod: values.salaryPeriod,
      targetStartDate: values.targetStartDate,
      reason: values.reason,
      justification: values.justification,
      hiringManagerId: values.hiringManagerId,
    };
    startTransition(async () => {
      const result = requisitionId
        ? await updateRequisitionAction(requisitionId, payload)
        : await createRequisitionAction(payload);
      if (!result.success) {
        toast.error(result.error ?? t("saveFailed"));
        return;
      }
      toast.success(requisitionId ? t("updated") : t("created"));
      onOpenChange(false);
      if (!requisitionId && result.id) router.push(`/dashboard/requisitions/${result.id}`);
      else router.refresh();
    });
  }

  const field = (name: string) => `${ids}-${name}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{requisitionId ? t("editTitle") : t("createTitle")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={field("title")}>{t("title")}</Label>
              <Input
                id={field("title")}
                required
                minLength={3}
                maxLength={200}
                value={values.title}
                onChange={(event) => set("title", event.target.value)}
                placeholder={t("titlePlaceholder")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("department")}>{t("department")}</Label>
              <Input
                id={field("department")}
                list={field("departments")}
                maxLength={120}
                value={values.department}
                onChange={(event) => set("department", event.target.value)}
              />
              <datalist id={field("departments")}>
                {departments.map((department) => (
                  <option key={department} value={department} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("openings")}>{t("openings")}</Label>
              <Input
                id={field("openings")}
                type="number"
                min={1}
                max={500}
                required
                value={values.openings}
                onChange={(event) => set("openings", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("location")}>{t("location")}</Label>
              <Input
                id={field("location")}
                maxLength={200}
                value={values.location}
                onChange={(event) => set("location", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("region")}>{t("region")}</Label>
              <Input
                id={field("region")}
                maxLength={120}
                value={values.region}
                onChange={(event) => set("region", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("employment")}>{t("employmentType")}</Label>
              <Select value={values.employmentType} onValueChange={(value) => set("employmentType", value as RequisitionFormValues["employmentType"])}>
                <SelectTrigger id={field("employment")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REQUISITION_EMPLOYMENT_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {tEmployment(type)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("workplace")}>{t("workplaceType")}</Label>
              <Select value={values.workplaceType} onValueChange={(value) => set("workplaceType", value as RequisitionFormValues["workplaceType"])}>
                <SelectTrigger id={field("workplace")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REQUISITION_WORKPLACE_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {tWorkplace(type)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("salaryMin")}>{t("salaryMin")}</Label>
              <Input
                id={field("salaryMin")}
                type="number"
                min={0}
                value={values.salaryMin}
                onChange={(event) => set("salaryMin", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("salaryMax")}>{t("salaryMax")}</Label>
              <Input
                id={field("salaryMax")}
                type="number"
                min={0}
                value={values.salaryMax}
                onChange={(event) => set("salaryMax", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("currency")}>{t("currency")}</Label>
              <Input
                id={field("currency")}
                maxLength={3}
                placeholder="EUR"
                value={values.currency}
                onChange={(event) => set("currency", event.target.value.toUpperCase())}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("period")}>{t("salaryPeriod")}</Label>
              <Select value={values.salaryPeriod || NONE} onValueChange={(value) => set("salaryPeriod", value === NONE ? "" : value)}>
                <SelectTrigger id={field("period")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{t("notSet")}</SelectItem>
                  {REQUISITION_SALARY_PERIODS.map((period) => (
                    <SelectItem key={period} value={period}>
                      {tPeriod(period)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("start")}>{t("targetStartDate")}</Label>
              <Input
                id={field("start")}
                type="date"
                value={values.targetStartDate}
                onChange={(event) => set("targetStartDate", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={field("manager")}>{t("hiringManager")}</Label>
              <Select value={values.hiringManagerId || NONE} onValueChange={(value) => set("hiringManagerId", value === NONE ? "" : value)}>
                <SelectTrigger id={field("manager")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>{t("notSet")}</SelectItem>
                  {hiringManagers.map((person) => (
                    <SelectItem key={person.userId} value={person.userId}>
                      {person.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={field("reason")}>{t("reason")}</Label>
              <Select value={values.reason} onValueChange={(value) => set("reason", value as RequisitionFormValues["reason"])}>
                <SelectTrigger id={field("reason")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REQUISITION_REASONS.map((reason) => (
                    <SelectItem key={reason} value={reason}>
                      {tReason(reason)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={field("justification")}>{t("justification")}</Label>
              <Textarea
                id={field("justification")}
                rows={4}
                maxLength={4000}
                value={values.justification}
                onChange={(event) => set("justification", event.target.value)}
                placeholder={t("justificationPlaceholder")}
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {requisitionId ? t("save") : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
