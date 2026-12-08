import { describe, expect, it } from "vitest";
import { validateKrxCashIndexPublication } from "./krx-cash-index-publication";

const points = [{ date: "2026-11-18", value: 100 }, { date: "2026-11-19", value: 111 }];
const special = {
  status: "ok", source: "KRX 정보데이터시스템", basis: "KRX 정규장 16:30 KST",
  asOf: "2026-11-19", fetchedAt: "2026-11-19T16:31:00+09:00",
};

describe("published KRX cash index closes", () => {
  it("validates actual session hours instead of accepting either close label on any date", () => {
    expect(validateKrxCashIndexPublication(points, special)).toMatchObject({ points, asOf: special.asOf });
    expect(() => validateKrxCashIndexPublication(points, { ...special, basis: "KRX 정규장 15:30 KST" })).toThrow();
    expect(() => validateKrxCashIndexPublication(points, { ...special, fetchedAt: "2026-11-19T16:29:59+09:00" })).toThrow();

    const ordinary = { ...special, asOf: "2026-11-18", basis: "KRX 정규장 15:30 KST" };
    expect(validateKrxCashIndexPublication(points.slice(0, 1), ordinary).asOf).toBe("2026-11-18");
    expect(() => validateKrxCashIndexPublication(points.slice(0, 1), { ...ordinary, basis: special.basis })).toThrow();
  });

  it("rejects an invalid source, incomplete metadata, and a mismatched or duplicate date series", () => {
    expect(() => validateKrxCashIndexPublication(points, { ...special, source: "통합 종가" })).toThrow();
    expect(() => validateKrxCashIndexPublication(points, { ...special, fetchedAt: undefined })).toThrow();
    expect(() => validateKrxCashIndexPublication(points.slice(0, 1), special)).toThrow();
    expect(() => validateKrxCashIndexPublication([points[0], ...points], special)).toThrow();
    expect(() => validateKrxCashIndexPublication([{ date: "2026-02-30", value: 100 }, ...points], special)).toThrow();
  });
});
