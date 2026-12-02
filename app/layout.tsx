import type { Metadata } from "next";
import { MarketLiveProvider } from "@/components/MarketLiveProvider";
import { Shell } from "@/components/Shell";
import { StockChartProvider } from "@/components/StockChartProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "mk리서치",
  description: "한국 주식의 야간 프록시와 수급, 공시, 무역 통계를 보는 개인 연구용 대시보드",
};

export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>
        <MarketLiveProvider>
          <StockChartProvider><Shell>{children}</Shell></StockChartProvider>
        </MarketLiveProvider>
      </body>
    </html>
  );
}
