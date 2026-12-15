/**
 * When the daily brief email goes out: once per local day, in the member's
 * morning (their own time zone, else the workspace's, else UTC). A scheduler
 * tick that misses the window (a stopped server) skips that day rather than
 * sending a "morning" brief in the evening. Pure.
 */

import { localDateKey, zonedParts } from "@/features/reports/window";

/** Local hours [from, to) in which the brief email may be sent. */
export const BRIEF_DIGEST_WINDOW = { fromHour: 8, toHour: 11 } as const;

/** A valid IANA zone, else the fallback, else UTC. */
export function resolveBriefTimeZone(
  ...candidates: Array<string | null | undefined>
): string {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: candidate });
      return candidate;
    } catch {
      // Unknown zone: try the next one.
    }
  }
  return "UTC";
}

/** The member's local day, "yyyy-mm-dd". */
export function briefDayKey(now: Date, timeZone: string): string {
  return localDateKey(now, resolveBriefTimeZone(timeZone));
}

/**
 * Whether the brief email is due for a member now, and for which local day.
 * Due inside the morning window when it has not been sent for that day yet.
 */
export function briefDigestDue(input: {
  now: Date;
  timeZone: string;
  lastSentOn: string | null;
}): { due: boolean; dayKey: string } {
  const zone = resolveBriefTimeZone(input.timeZone);
  const dayKey = localDateKey(input.now, zone);
  const { hour } = zonedParts(input.now, zone);
  const inWindow = hour >= BRIEF_DIGEST_WINDOW.fromHour && hour < BRIEF_DIGEST_WINDOW.toHour;
  return { due: inWindow && input.lastSentOn !== dayKey, dayKey };
}
