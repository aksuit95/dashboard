import { rejectUnauthorizedCron } from "@/lib/cron-auth";
import { krxCloseTime } from "@/config/market-calendar";
import { closeDate, usRefreshDate } from "@/lib/market/daily-close";
import { publishedProxyClose } from "@/lib/sources/proxy-publication";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request, context: { params: Promise<{ market: string }> }) {
  const unauthorized = rejectUnauthorizedCron(request);
  if (unauthorized) return unauthorized;
  const { market } = await context.params;
  if (market !== "kr" && market !== "us") {
    return Response.json({ error: "Unknown market" }, { status: 400 });
  }
  try {
    const now = new Date();
    const snapshot = await publishedProxyClose();
    const adr = snapshot.adr.at(-1);
    const adrCloseDate = adr?.adrDate ?? null;
    const fxDate = adr?.fxDate ?? null;
    const expectedCloseDate = market === "kr" ? closeDate(now) : usRefreshDate(now);
    const isCurrent = market === "kr"
      ? snapshot.closeDate === expectedCloseDate
      : adrCloseDate === expectedCloseDate && fxDate === expectedCloseDate;
    const publicationStatus = market === "kr" && krxCloseTime(expectedCloseDate) !== "15:30"
      ? "missing"
      : isCurrent ? "current" : "stale";
    return Response.json({
      ok: true, market, koreanCloseDate: snapshot.closeDate, adrCloseDate, fxDate,
      expectedCloseDate, publicationStatus,
    });
  } catch {
    return Response.json({ ok: false, market, error: "Daily close refresh failed" }, { status: 503 });
  }
}
