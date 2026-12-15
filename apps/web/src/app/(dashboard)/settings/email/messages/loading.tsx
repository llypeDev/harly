import { getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

const CARDS = [4, 4, 4];

/** Mirrors settings/email/messages/page.tsx: three cards of message rows. */
export default async function EmailMessagesLoading() {
  const t = await getTranslations("pages.settingsEmail.loading");
  return (
    <div aria-busy="true" className="space-y-6">
      <span className="sr-only">{t("loading")}</span>
      {CARDS.map((rows, card) => (
        <Card key={card} className="gap-0 overflow-hidden p-0">
          <div className="flex items-start gap-4 p-6">
            <Skeleton className="size-10 shrink-0 rounded-[var(--radius-btn)]" />
            <div className="min-w-0 flex-1 space-y-2 pt-0.5">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-3.5 w-full max-w-md" />
            </div>
          </div>
          <div className="divide-y divide-hairline border-t border-hairline">
            {Array.from({ length: rows }).map((_, row) => (
              <div key={row} className="flex items-center justify-between gap-6 px-5 py-4">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-40" />
                  <Skeleton className="h-3 w-full max-w-sm" />
                </div>
                <Skeleton className="h-9 w-40 shrink-0 rounded-[var(--radius-btn)]" />
              </div>
            ))}
          </div>
        </Card>
      ))}
    </div>
  );
}
