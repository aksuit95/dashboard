import { describe, expect, it } from "vitest";
import {
  canWriteBriefingJudgment,
  dueBriefingJudgments,
  JUDGMENT_STORAGE_KEY,
  markBriefingJudgmentChecked,
  nextBriefingTradingDay,
  readBriefingJudgments,
  saveBriefingJudgment,
  type JudgmentFields,
} from "./briefing-judgment";

const empty = { fact: "", interpretation: "", nextCheck: "" };
const fields: JudgmentFields = {
  fact: "지수 상승",
  interpretation: "강세가 일부 업종에 집중",
  nextCheck: "강세 업종이 늘어나는지 확인",
};

function browserStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

describe("briefing judgment calendar", () => {
  it("skips holidays and weekends while treating exceptional sessions as trading days", () => {
    expect(nextBriefingTradingDay("2026-12-24")).toBe("2026-12-28");
    expect(nextBriefingTradingDay("2026-11-18")).toBe("2026-11-19");
    expect(nextBriefingTradingDay("2026-12-30")).toBe("2027-01-04");
    expect(nextBriefingTradingDay("2026-02-30")).toBeNull();
  });

  it("allows writing after the actual KRX close and keeps unverified or closed dates unavailable", () => {
    expect(canWriteBriefingJudgment("2026-12-09", new Date("2026-12-09T15:29:59+09:00"))).toBe(false);
    expect(canWriteBriefingJudgment("2026-12-09", new Date("2026-12-09T15:30:00+09:00"))).toBe(true);
    expect(canWriteBriefingJudgment("2026-11-19", new Date("2026-11-19T15:30:00+09:00"))).toBe(false);
    expect(canWriteBriefingJudgment("2026-11-19", new Date("2026-11-19T16:30:00+09:00"))).toBe(true);
    expect(canWriteBriefingJudgment("2026-12-25", new Date("2026-12-25T17:00:00+09:00"))).toBe(false);
    expect(canWriteBriefingJudgment("2027-01-04", new Date("2027-01-04T17:00:00+09:00"))).toBe(true);
  });

  it("opens a reminder by the due trading morning and carries it forward until checked", () => {
    const storage = browserStorage();
    const date = "2026-12-24";
    const pending = saveBriefingJudgment(storage, date, fields);
    expect(dueBriefingJudgments(pending, "2026-12-27")).toEqual([]);
    const reminder = [{ date, due: "2026-12-28", nextCheck: fields.nextCheck }];
    expect(dueBriefingJudgments(pending, "2026-12-28")).toEqual(reminder);
    expect(dueBriefingJudgments(pending, "2026-12-29")).toEqual(reminder);
    expect(dueBriefingJudgments(markBriefingJudgmentChecked(storage, date), "2026-12-29")).toEqual([]);
  });
});

describe("briefing judgment storage", () => {
  it("trims input, preserves other dates, and removes a cleared entry", () => {
    const storage = browserStorage();
    expect(readBriefingJudgments(storage)).toEqual({});
    const firstDate = "2026-12-07";
    const secondDate = "2026-12-08";
    saveBriefingJudgment(storage, firstDate, { ...fields, fact: `  ${fields.fact}\n` });
    saveBriefingJudgment(storage, secondDate, { ...empty, nextCheck: " 주도 업종 " });
    expect(readBriefingJudgments(storage)).toEqual({
      [firstDate]: { ...fields, checked: false },
      [secondDate]: { ...empty, nextCheck: "주도 업종", checked: false },
    });
    expect(saveBriefingJudgment(storage, firstDate, { ...empty, fact: " \n " })).toEqual({
      [secondDate]: { ...empty, nextCheck: "주도 업종", checked: false },
    });
  });

  it("reopens the reminder only when its text changes", () => {
    const storage = browserStorage();
    const date = "2026-12-08";
    saveBriefingJudgment(storage, date, fields);
    expect(markBriefingJudgmentChecked(storage, date)[date].checked).toBe(true);
    expect(saveBriefingJudgment(storage, date, { ...fields, fact: "다른 사실", nextCheck: ` ${fields.nextCheck} ` })[date].checked).toBe(true);
    expect(saveBriefingJudgment(storage, date, { ...fields, nextCheck: "다른 확인 항목" })[date].checked).toBe(false);
  });

  it("reports unreadable storage without replacing it on save", () => {
    const storage = browserStorage();
    const malformed = JSON.stringify({ "2026-12-08": { nextCheck: 1 } });
    storage.setItem(JUDGMENT_STORAGE_KEY, malformed);
    expect(() => readBriefingJudgments(storage)).toThrow("저장된 내 판단");
    expect(() => saveBriefingJudgment(storage, "2026-12-08", fields)).toThrow("저장된 내 판단");
    expect(storage.getItem(JUDGMENT_STORAGE_KEY)).toBe(malformed);
  });
});
