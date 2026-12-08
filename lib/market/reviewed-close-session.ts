import { minerviniSession } from "@/lib/market/minervini-session";

/** Wait for the regular close and the usual publication cutoff. */
export function reviewedCloseSession(now = new Date(), publicationDelayMinutes = 30): string {
  return minerviniSession(now, 15 * 60 + 30 + publicationDelayMinutes);
}
