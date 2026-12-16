import type { Metadata } from "next";
import { MarketLiveProvider } from "@/components/MarketLiveProvider";
import { Shell } from "@/components/Shell";
import { StockChartProvider } from "@/components/StockChartProvider";
import "./globals.css";
import "./research.css";

export const metadata: Metadata = {
  title: "mk리서치",
  description: "한국 주식의 야간 프록시와 수급, 공시, 무역 통계를 보는 개인 연구용 대시보드",
};

export const dynamic = "force-dynamic";

function sectorArtifactUrl() {
  const configured = process.env.CLAUDE_SECTOR_ARTIFACT_URL;
  if (!configured) return undefined;
  try {
    const url = new URL(configured);
    if (url.origin === "https://claude.ai" && !url.username && !url.password && /^\/artifact\/[\w-]+\/?$/.test(url.pathname)) {
      return url.href;
    }
  } catch { /* Ignore a malformed setting. */ }
  return undefined;
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>
        <MarketLiveProvider>
          <StockChartProvider><Shell sectorArtifactHref={sectorArtifactUrl()}>{children}</Shell></StockChartProvider>
        </MarketLiveProvider>
      </body>
    </html>
  );
}
