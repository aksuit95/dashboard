import { readFile } from "node:fs/promises";
import path from "node:path";
import { krxCloseAt, krxCloseTimeKst } from "@/config/market-calendar";
import { isKrxCashIndexSource } from "./naver-cash-index";

type Market = "KOSPI" | "KOSDAQ" | "kospi" | "kosdaq";
type Point = { date: string; value: number };

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function validateKrxCashIndexPublication(points: unknown, metadata: unknown) {
  const meta = metadata as Record<string, unknown> | null;
  if (meta?.status !== "ok" || typeof meta.source !== "string" || !isKrxCashIndexSource(meta.source) ||
      !isIsoDate(meta.asOf) || meta.basis !== "KRX 정규장 " + krxCloseTimeKst(meta.asOf) ||
      typeof meta.fetchedAt !== "string" || !Number.isFinite(Date.parse(meta.fetchedAt)) ||
      Date.parse(meta.fetchedAt) < krxCloseAt(meta.asOf)) {
    throw new Error("저장된 KRX 지수 종가 기준 확인 실패");
  }
  if (!Array.isArray(points) || points.at(-1)?.date !== meta.asOf) {
    throw new Error("저장된 KRX 지수 종가 기준일 불일치");
  }
  let previous = "";
  for (const point of points) {
    if (!isIsoDate(point?.date) || point.date <= previous || !Number.isFinite(point.value) || point.value <= 0) {
      throw new Error("저장된 KRX 지수 시계열 형식 오류");
    }
    previous = point.date;
  }
  return { points: points as Point[], asOf: meta.asOf, source: meta.source, fetchedAt: meta.fetchedAt };
}

export async function readKrxCashIndexPublication(market: Market, root = process.cwd()) {
  const file = path.join(root, "public", "data", "market-indicators-live", market.toLowerCase());
  const [points, metadata] = await Promise.all([
    readFile(file + ".json", "utf8").then(JSON.parse),
    readFile(file + ".meta.json", "utf8").then(JSON.parse),
  ]);
  return validateKrxCashIndexPublication(points, metadata);
}
