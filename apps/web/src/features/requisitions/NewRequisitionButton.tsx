"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

import { RequisitionFormDialog } from "./RequisitionFormDialog";

export function NewRequisitionButton({
  hiringManagers,
  departments,
}: {
  hiringManagers: Array<{ userId: string; name: string }>;
  departments: string[];
}) {
  const t = useTranslations("features.requisitions.list");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus className="size-4" aria-hidden />
        {t("new")}
      </Button>
      {open ? (
        <RequisitionFormDialog
          open
          onOpenChange={setOpen}
          hiringManagers={hiringManagers}
          departments={departments}
        />
      ) : null}
    </>
  );
}
