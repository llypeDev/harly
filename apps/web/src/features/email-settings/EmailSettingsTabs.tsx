"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

import type { EmailSettingsTabKey } from "./tabs";

/**
 * Local navigation for Settings → Email & messages. Shown on the tab pages
 * only: the connection forms below them (configure, replies) keep their own
 * back link instead.
 */
export function EmailSettingsTabs({
  tabs,
}: {
  tabs: ReadonlyArray<{ href: string; key: EmailSettingsTabKey }>;
}) {
  const t = useTranslations("features.emailSettings.tabs");
  const pathname = usePathname();
  if (!tabs.some((tab) => tab.href === pathname)) return null;

  return (
    <nav
      aria-label={t("label")}
      className="scrollbar-hide mb-5 flex w-fit max-w-full gap-1 overflow-x-auto rounded-full bg-soft-kraft p-1"
    >
      {tabs.map((tab) => {
        const active = tab.href === pathname;
        return (
          <Link
            key={tab.href}
            href={tab.href as Route}
            aria-current={active ? "page" : undefined}
            className={cn(
              "shrink-0 whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
              active
                ? "bg-pure-snow font-medium text-near-ink"
                : "text-soft-ink hover:text-near-ink",
            )}
          >
            {t(tab.key)}
          </Link>
        );
      })}
    </nav>
  );
}
