import { getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/** Mirrors settings/email/delivery/page.tsx: the delivery log, then the suppression list. */
export default async function EmailDeliveryLoading() {
  const t = await getTranslations("pages.settingsEmail.loading");
  return (
    <div aria-busy="true" className="space-y-6">
      <span className="sr-only">{t("loading")}</span>
      {[5, 2].map((rows, card) => (
        <Card key={card} className="flex flex-col gap-4 p-5">
          <div className="space-y-2">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-3.5 w-full max-w-xl" />
          </div>
          {card === 0 ? (
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-8 w-20 rounded-[var(--radius-btn)]" />
              ))}
            </div>
          ) : null}
          <div>
            {Array.from({ length: rows }).map((_, i) => (
              <div key={i} className="flex items-center justify-between gap-4 border-t border-hairline py-3">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-48 max-w-full" />
                  <Skeleton className="h-3 w-32" />
                </div>
                <Skeleton className="h-5 w-16 shrink-0 rounded-full" />
              </div>
            ))}
          </div>
        </Card>
      ))}
    </div>
  );
}
