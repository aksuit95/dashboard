"use client";
import { krxCloseTime } from "@/config/market-calendar";

import { useEffect, useState } from "react";
import { RangeChart } from "@/components/RangeChart";
import { formatNumber, formatSigned } from "@/lib/format";
import { useDailyClose } from "@/components/useDailyClose";
import { timeText } from "@/lib/market/market-hours";

type Point = { date: string; value: number; commonKrw: number; adrPerShareKrw: number; adrDate?: string; fxDate?: string };
type Snapshot = {
  points: Point[];
  krSource?: "KRX_OPEN_API" | "NAVER_KRX_REGULAR";
  krFetchedAt?: string;
  usFetchedAt?: string;
  expectedUsAsOf?: string;
  usAsOf?: string;
  fxCloseAt?: string;
  usdkrw?: number;
  adrUsd?: number;
};

function isBook(value: unknown): value is Snapshot {
  if (!value || typeof value !== "object" || !Array.isArray((value as { points?: unknown }).points)) return false;
  return (value as { points: unknown[] }).points.every((point) => {
    if (!point || typeof point !== "object") return false;
    const row = point as Point;
    return typeof row.date === "string" && Number.isFinite(row.value) && Number.isFinite(row.commonKrw) && Number.isFinite(row.adrPerShareKrw);
  });
}

export function AdrPremiumChart() {
  const dailyClose = useDailyClose(true);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let loading = false;
    async function load() {
      if (controller.signal.aborted || document.hidden || loading) return;
      clearTimeout(timer);
      loading = true;
      try {
        const response = await fetch("/api/proxy/adr-premium", { signal: controller.signal });
        const payload: unknown = await response.json();
        if (!response.ok) {
          const message = payload && typeof payload === "object" && typeof (payload as { error?: unknown }).error === "string"
            ? (payload as { error: string }).error
            : "괴리율을 불러오지 못했습니다.";
          setError(message);
          return;
        }
        if (!isBook(payload)) {
          setError("괴리율 응답이 비어 있습니다.");
          return;
        }
        if (controller.signal.aborted) return;
        setError(null);
        setSnapshot(payload);
        if (payload.usAsOf !== payload.expectedUsAsOf || !payload.fxCloseAt) {
          timer = setTimeout(load, 3 * 60_000);
        }
      } catch (reason) {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        setError("괴리율을 불러오지 못했습니다.");
      } finally {
        loading = false;
      }
    }
    void load();
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [dailyClose]);

  const { points, krSource, krFetchedAt, usFetchedAt, expectedUsAsOf, fxCloseAt, usdkrw, adrUsd } = snapshot ?? {};
  const pending = expectedUsAsOf && (snapshot?.usAsOf !== expectedUsAsOf || !fxCloseAt);
  const latest = points?.at(-1) ?? null;
  const tone = latest == null || latest.value === 0 ? "text-zinc-200" : latest.value > 0 ? "text-rose-400" : "text-sky-400";

  return (
    <section className="rounded-xl border border-white/10 bg-[#151a22] p-4 lg:col-span-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">SK하이닉스 본주 · 미국 ADR 괴리율</h3>
          <p className="mt-1 text-xs text-zinc-500">SKHY 1 ADS = 보통주 0.1주. 최신 한국 종가와 확정된 미국 본장 ADR·환율을 비교합니다.</p>
        </div>
        {latest ? (
          <p className={`text-2xl font-semibold tabular-nums ${tone}`}>{formatSigned(latest.value)}%</p>
        ) : null}
      </div>
      {latest ? (
        <p className="mt-2 text-xs text-zinc-400">
          본주 {latest.date} {krxCloseTime(latest.date)} KST · ₩{formatNumber(latest.commonKrw, 0)} · ADR 1주 환산 ₩{formatNumber(latest.adrPerShareKrw, 0)}
          {latest.adrDate ? ` · ADR ${latest.adrDate} 미국 정규장 종가${adrUsd ? ` $${formatNumber(adrUsd, 2)}` : ""}` : ""}
          {latest.fxDate ? ` · USD/KRW ${latest.fxDate}${fxCloseAt ? ` ${timeText(Date.parse(fxCloseAt), "America/New_York")} ET` : " 일별 값"}${usdkrw ? ` ₩${formatNumber(usdkrw, 2)}` : ""}` : ""}
        </p>
      ) : null}
      {pending ? <p className="mt-2 text-xs text-amber-300">{expectedUsAsOf} 미국 정규장 ADR·환율 반영 대기 중입니다. 마지막 저장값을 표시합니다.</p> : null}
      <p className="mt-2 text-xs text-zinc-500">한국 KRX 15:30 정규장 종가 · ADR 및 마감 시점 환율 Yahoo Finance · 미국 정규장 마감 25분 후 수집 예약 · 휴장일은 직전 완료 거래일 기준{krSource ? ` · 한국 종가 출처 ${krSource === "KRX_OPEN_API" ? "KRX Open API" : "네이버 KRX 정규장"}` : ""}{krFetchedAt ? ` · 한국 수집 ${new Date(krFetchedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false })} KST` : ""}{usFetchedAt ? ` · 미국·환율 수집 ${new Date(usFetchedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false })} KST` : ""}</p>
      <div className="mt-4">
        {points == null && !error ? <p className="py-8 text-sm text-zinc-500">괴리율 차트를 불러오는 중입니다.</p> : null}
        {error ? <p className="py-8 text-sm text-amber-300">{error}</p> : null}
        {points && points.length === 0 ? <p className="py-8 text-sm text-zinc-500">겹치는 거래일이 없습니다.</p> : null}
        {points && points.length > 0 ? <RangeChart points={points} digits={2} color="#38bdf8" /> : null}
      </div>
    </section>
  );
}
