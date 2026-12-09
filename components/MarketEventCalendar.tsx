"use client";

import { useState, type ReactNode } from "react";
import { addDays, type MarketEvent } from "@/lib/events/calendar";

type CalendarEntry = Pick<MarketEvent, "id" | "date" | "time" | "title" | "category">;
type Props = {
  today: string;
  end: string;
  entries: CalendarEntry[];
  details: Record<string, ReactNode>;
};

const weekdays = ["일", "월", "화", "수", "목", "금", "토"];
const fullDate = new Intl.DateTimeFormat("ko-KR", { dateStyle: "full", timeZone: "UTC" });
const monthLabel = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", timeZone: "UTC" });
const utcDate = (date: string) => new Date(`${date}T00:00:00Z`);
const dot = (category: CalendarEntry["category"]) => category === "실적" ? "bg-rose-400" : "bg-sky-400";

export default function MarketEventCalendar({today, end, entries, details}: Props) {
  const [selected, setSelected] = useState(today);
  const firstOfMonth = `${selected.slice(0, 7)}-01`;
  const first = utcDate(firstOfMonth);
  const nextMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const lastOfMonth = addDays(nextMonth, -1);
  const startOfGrid = addDays(firstOfMonth, -first.getUTCDay());
  const weekCount = Math.ceil((first.getUTCDay() + Number(lastOfMonth.slice(-2))) / 7);
  const entriesByDate = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    const day = entriesByDate.get(entry.date) ?? [];
    day.push(entry);
    entriesByDate.set(entry.date, day);
  }

  return <>
    <section aria-label="월간 일정" className="overflow-hidden rounded-xl border border-white/10 bg-[#151a22]">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3 sm:p-4">
        <div className="flex items-center gap-2">
          <button type="button" aria-label="이전 달" disabled={firstOfMonth <= today} onClick={() => setSelected(today)}
            className="size-9 rounded-lg border border-white/15 text-lg text-white hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent">‹</button>
          <h2 aria-live="polite" className="min-w-28 text-center text-base font-semibold tabular-nums text-white sm:text-lg">{monthLabel.format(first)}</h2>
          <button type="button" aria-label="다음 달" disabled={nextMonth > end} onClick={() => setSelected(nextMonth)}
            className="size-9 rounded-lg border border-white/15 text-lg text-white hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent">›</button>
          <button type="button" onClick={() => setSelected(today)} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-zinc-200 hover:bg-white/10">오늘</button>
        </div>
        <ul className="flex gap-4 text-xs text-zinc-300" aria-label="일정 종류">
          {(["매크로", "실적"] as const).map(category => <li key={category} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`size-2 rounded-full ${dot(category)}`}/>{category}
          </li>)}
        </ul>
      </div>
      <table aria-label={monthLabel.format(first) + " 일정"} className="w-full table-fixed border-collapse">
        <thead className="border-y border-white/10 bg-white/[0.035]">
          <tr>{weekdays.map((day, index) => <th key={day} scope="col" className={`py-2 text-xs font-medium ${index === 0 ? "text-rose-300" : index === 6 ? "text-sky-300" : "text-zinc-300"}`}>{day}</th>)}</tr>
        </thead>
        <tbody>
          {Array.from({length:weekCount}, (_, week) => <tr key={week}>
            {weekdays.map((day, col) => {
              const date = addDays(startOfGrid, week * 7 + col);
              const inMonth = date.startsWith(firstOfMonth.slice(0, 7));
              const inRange = inMonth && date >= today && date <= end;
              const dayEntries = entriesByDate.get(date) ?? [];
              const isToday = date === today;
              const isSelected = date === selected && inRange;
              const dayNumber = Number(date.slice(-2));
              const dayTone = col === 0 ? "text-rose-300" : col === 6 ? "text-sky-300" : "text-zinc-200";
              return <td key={day} className="border-b border-r border-white/10 align-top last:border-r-0">
                {inRange ? <button type="button" aria-label={`${fullDate.format(utcDate(date))}, 일정 ${dayEntries.length}건`}
                  aria-pressed={isSelected} aria-current={isToday ? "date" : undefined} aria-controls="calendar-day-details"
                  onClick={() => setSelected(date)}
                  className={`flex h-[4.25rem] w-full flex-col items-start overflow-hidden px-1 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-sky-300 focus-visible:-outline-offset-2 sm:h-26 sm:px-2 ${isSelected ? "bg-sky-400/12 ring-1 ring-inset ring-sky-300/65" : "hover:bg-white/[0.065]"}`}>
                  <span className={`inline-flex size-6 items-center justify-center rounded-md text-xs font-semibold tabular-nums ${isToday ? "bg-sky-300 text-slate-950" : dayTone}`}>{dayNumber}</span>
                  {dayEntries.length > 0 && <>
                    <span aria-hidden="true" className="mt-1 flex flex-wrap items-center gap-0.5 sm:hidden">
                      {[...new Set(dayEntries.map(entry => entry.category))].map(category => <span key={category} className={`size-1.5 rounded-full ${dot(category)}`}/>)}
                      <span className="text-[10px] tabular-nums text-zinc-300">{dayEntries.length}</span>
                    </span>
                    <span className="mt-0.5 hidden w-full space-y-0.5 sm:block">
                      {dayEntries.slice(0, 2).map(entry => <span key={entry.id} title={entry.title} className="flex items-center gap-1 truncate rounded bg-white/[0.06] px-1 py-0.5 text-[11px] leading-4 text-zinc-200">
                        <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dot(entry.category)}`}/>
                        {entry.time && <span className="hidden shrink-0 tabular-nums text-zinc-400 md:inline">{entry.time}</span>}
                        <span className="truncate">{entry.title}</span>
                      </span>)}
                      {dayEntries.length > 2 && <span className="block px-1 text-[10px] leading-3 text-sky-200">+{dayEntries.length - 2}건</span>}
                    </span>
                  </>}
                </button> : <span className="block h-[4.25rem] bg-black/10 px-2 py-2 text-xs tabular-nums text-zinc-500 sm:h-26">{dayNumber}</span>}
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </section>
    <section id="calendar-day-details" aria-labelledby="calendar-day-title" className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] p-4">
      <h2 id="calendar-day-title" aria-live="polite" className="text-sm font-semibold text-white">{fullDate.format(utcDate(selected))} 일정</h2>
      {details[selected] ?? <p className="mt-3 text-sm text-zinc-400">이 날짜에 확인된 일정이 없습니다.</p>}
    </section>
  </>;
}
