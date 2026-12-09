"use client";

import { useEffect, useState, type FormEvent } from "react";
import { resolvePeriod } from "@/lib/market/briefing";
import { localDate } from "@/lib/market/market-hours";
import {
  canWriteBriefingJudgment, dueBriefingJudgments, JUDGMENT_STORAGE_KEY, markBriefingJudgmentChecked,
  nextBriefingTradingDay, readBriefingJudgments, saveBriefingJudgment,
  type BriefingJudgment as Judgment, type BriefingJudgments, type JudgmentFields,
} from "@/lib/market/briefing-judgment";

const emptyFields: JudgmentFields = { fact: "", interpretation: "", nextCheck: "" };
const prompts = [
  { key: "fact", label: "확인한 사실", placeholder: "오늘 수치로 확인한 변화" },
  { key: "interpretation", label: "내 해석과 틀렸다고 볼 조건", placeholder: "어떻게 해석했고, 어떤 변화면 판단을 고칠지" },
  { key: "nextCheck", label: "다음 거래일에 확인할 것", placeholder: "다음 거래일에 다시 볼 지표나 화면" },
] as const;

function JudgmentEditor({ date, note, disabled, onSave }: {
  date: string;
  note?: Judgment;
  disabled: boolean;
  onSave: (fields: JudgmentFields) => void;
}) {
  const [draft, setDraft] = useState<JudgmentFields | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const original = note ?? emptyFields;
  const fields = draft ?? original;
  const changed = prompts.some(({ key }) => fields[key].trim() !== original[key]);
  const next = date ? nextBriefingTradingDay(date) : null;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !changed) return;
    try {
      onSave(fields);
      setDraft(null);
      setNotice({ text: "판단을 저장했습니다." });
    } catch {
      setNotice({ text: "이 브라우저에 판단을 저장하지 못했습니다.", error: true });
    }
  }

  return <form onSubmit={save} className="mt-3 space-y-3">
    <div className="grid gap-3 lg:grid-cols-3">
      {prompts.map(({ key, label, placeholder }) => <label key={key} className="block text-sm text-zinc-200">
        <span className="font-medium">{label}</span>
        <textarea value={fields[key]} rows={2} placeholder={placeholder} disabled={disabled} onChange={event => {
          setDraft({ ...fields, [key]: event.target.value });
          setNotice(null);
        }} className="mt-1.5 block w-full rounded-lg border border-white/15 bg-zinc-950/45 px-3 py-2 text-sm leading-5 placeholder:text-zinc-500 disabled:opacity-50" />
      </label>)}
    </div>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <button type="submit" disabled={disabled || !changed} className="rounded-lg border border-emerald-300/25 px-3 py-1.5 text-sm font-semibold text-emerald-200 hover:bg-emerald-400/10 disabled:opacity-40">판단 저장</button>
      {fields.nextCheck.trim() && !disabled && <p className="text-xs text-zinc-400">
        {next ? `다음 확인일 ${next}${note?.checked && fields.nextCheck.trim() === note.nextCheck ? " · 확인 완료" : ""}` : "다음 거래일 일정 확인이 필요합니다."}
      </p>}
      {notice && <p role={notice.error ? "alert" : "status"} className={`text-xs ${notice.error ? "text-rose-300" : "text-emerald-200"}`}>{notice.text}</p>}
    </div>
  </form>;
}

export function BriefingJudgment({ reportDate }: { reportDate?: string }) {
  const [now, setNow] = useState<Date | null>(null);
  const [startingDate, setStartingDate] = useState("");
  const [selection, setSelection] = useState<{ reportDate?: string; date: string } | null>(null);
  const [notes, setNotes] = useState<BriefingJudgments>({});
  const [storageError, setStorageError] = useState(false);
  const [reviewNotice, setReviewNotice] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    function read() {
      try {
        setNotes(readBriefingJudgments(window.localStorage));
        setStorageError(false);
      } catch {
        setStorageError(true);
      }
    }
    function updateOnStorage(event: StorageEvent) {
      if (event.key === JUDGMENT_STORAGE_KEY || event.key === null) read();
    }
    function updateTime() { setNow(new Date()); }
    const initial = new Date();
    const today = localDate(initial.getTime());
    try { setStartingDate(resolvePeriod("daily", today, initial).end); }
    catch { setStartingDate(today); }
    setNow(initial);
    read();
    window.addEventListener("storage", updateOnStorage);
    window.addEventListener("focus", updateTime);
    const timer = window.setInterval(updateTime, 60_000);
    return () => {
      window.removeEventListener("storage", updateOnStorage);
      window.removeEventListener("focus", updateTime);
      window.clearInterval(timer);
    };
  }, []);

  if (!now) return null;
  const today = localDate(now.getTime());
  const date = selection && selection.reportDate === reportDate ? selection.date : reportDate ?? startingDate;
  const canWrite = canWriteBriefingJudgment(date, now);
  const due = dueBriefingJudgments(notes, today);

  function markChecked(date: string) {
    try {
      setNotes(markBriefingJudgmentChecked(window.localStorage, date));
      setReviewNotice({ text: "확인 완료로 표시했습니다." });
    } catch {
      setReviewNotice({ text: "확인 상태를 저장하지 못했습니다.", error: true });
    }
  }

  return <section className="rounded-xl border border-white/10 bg-white/[0.03] p-4 sm:p-5" aria-labelledby="briefing-judgment-heading">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="briefing-judgment-heading" className="font-bold">내 판단</h2>
        <p className="mt-1 text-xs text-zinc-400">완료된 거래일별로 기록합니다. 이 브라우저에 보관됩니다.</p>
      </div>
      <label className="flex items-center gap-2 text-xs text-zinc-400">
        기록 기준일
        <input type="date" value={date} max={today} onChange={event => setSelection({ reportDate, date: event.target.value })}
          className="rounded-lg border border-white/15 bg-zinc-900 px-2.5 py-1.5 text-sm text-zinc-100" />
      </label>
    </div>
    {due.length > 0 && <section aria-labelledby="briefing-check-heading" className="mt-4 rounded-lg border border-emerald-300/20 bg-emerald-400/[0.06] p-3">
      <h3 id="briefing-check-heading" className="text-sm font-semibold text-emerald-200">다시 확인할 내용</h3>
      <ul className="mt-1 divide-y divide-white/10">
        {due.map(item => <li key={item.date} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div className="min-w-0 flex-1 basis-52">
            <p className="text-xs text-zinc-400">{item.date}에 작성 · {item.due === today ? "오늘 확인" : `확인 예정일 ${item.due}`}</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-zinc-100">{item.nextCheck}</p>
          </div>
          <button type="button" disabled={storageError} onClick={() => markChecked(item.date)}
            aria-label={`${item.date} 기록 확인 완료`} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold hover:bg-white/10 disabled:opacity-40">확인 완료</button>
        </li>)}
      </ul>
    </section>}
    {reviewNotice && <p role={reviewNotice.error ? "alert" : "status"} className={`mt-2 text-xs ${reviewNotice.error ? "text-rose-300" : "text-emerald-200"}`}>{reviewNotice.text}</p>}
    {storageError && <p role="alert" className="mt-3 text-sm text-rose-300">이 브라우저에 저장한 판단을 읽을 수 없습니다.</p>}
    {!canWrite && <p className="mt-3 text-xs text-zinc-400">검증된 KRX 캘린더에서 마감이 끝난 거래일을 선택해 주세요.</p>}
    <JudgmentEditor key={date} date={date} note={notes[date]} disabled={storageError || !canWrite} onSave={fields => {
      setNotes(saveBriefingJudgment(window.localStorage, date, fields));
    }} />
  </section>;
}
