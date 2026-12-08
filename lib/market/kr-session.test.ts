import { describe, expect, it } from "vitest";
import { formatHm, seoulSession, sessionSpans } from "@/lib/market/kr-session";

describe("한국 장 세션", () => {
  it("16:45 는 애프터, 정규장과 NXT 프리마켓을 구분한다", () => {
    expect(seoulSession(new Date("2026-10-30T07:45:00Z")).label).toBe("KR 애프터");
    expect(seoulSession(new Date("2026-10-30T01:00:00Z")).label).toBe("KR 정규");
    expect(seoulSession(new Date("2026-10-30T06:40:00Z")).label).toBe("NXT");
    expect(seoulSession(new Date("2026-10-29T23:30:00Z")).label).toBe("NXT");
    expect(seoulSession(new Date("2026-10-30T12:00:00Z")).label).toBe("휴장");
  });

  it("서울 토요일 오전에도 뉴욕 금요일이면 미국 정규장이다", () => {
    expect(seoulSession(new Date("2026-10-30T14:00:00Z")).label).toBe("US 정규");
    expect(seoulSession(new Date("2026-10-30T19:00:00Z")).label).toBe("US 정규");
    expect(seoulSession(new Date("2026-10-31T03:00:00Z")).label).toBe("휴장");
  });

  it("미국 정규장을 서울 날짜 경계에 맞춰 그린다", () => {
    const us = (date: string) => sessionSpans(date).filter(span => span.kind === "us")
      .map(span => [formatHm(span.start), formatHm(span.end)]);
    expect(us("2026-10-30")).toEqual([["00:00", "05:00"], ["22:30", "24:00"]]);
    expect(us("2026-11-02")).toEqual([["23:30", "24:00"]]);
    expect(us("2026-11-03")).toEqual([["00:00", "06:00"], ["23:30", "24:00"]]);
    expect(us("2026-11-28")).toEqual([["00:00", "03:00"]]);
    expect(seoulSession(new Date("2026-11-28T02:59:59+09:00")).kind).toBe("us");
    expect(seoulSession(new Date("2026-11-28T03:00:00+09:00")).kind).toBe("closed");
  });

  it("공휴일과 수능일에는 공통 시간표의 구간만 표시한다", () => {
    expect(seoulSession(new Date("2026-10-09T10:00:00+09:00"))).toEqual({ kind: "closed", label: "한글날" });
    expect(seoulSession(new Date("2026-11-19T09:59:59+09:00")).kind).toBe("closed");
    expect(seoulSession(new Date("2026-11-19T10:00:00+09:00")).kind).toBe("kr");
    expect(seoulSession(new Date("2026-11-19T16:29:59+09:00")).kind).toBe("kr");
    expect(seoulSession(new Date("2026-11-19T16:30:00+09:00")).kind).toBe("closed");
    expect(sessionSpans("2026-11-19").filter(span => span.kind !== "us"))
      .toEqual([{ kind: "kr", start: 600, end: 990 }]);
  });
});
