import { PageHeader } from "@/components/PageHeader";
import { DataFreshness } from "@/components/DataFreshness";
import { getDb } from "@/lib/db/client";
import { listIngestRuns } from "@/lib/db/quotes";
import { revalidatePath } from "next/cache";
import { ingestQuotes } from "@/lib/ingest/run";
import { loadPostCloseStatus, type PostCloseStatusRow } from "@/lib/market/post-close-status";

export const dynamic = "force-dynamic";

const stateLabels: Record<PostCloseStatusRow["status"], { label: string; color: string }> = {
  ready: { label: "확정", color: "border-emerald-300/25 bg-emerald-400/10 text-emerald-200" },
  waiting: { label: "수집 대기", color: "border-sky-300/25 bg-sky-400/10 text-sky-200" },
  delayed: { label: "지연", color: "border-amber-300/25 bg-amber-400/10 text-amber-200" },
  "special-missing": { label: "특별 운영일 결측", color: "border-rose-300/25 bg-rose-400/10 text-rose-200" },
};

const seoulTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "medium",
});

function StatusTime({ value }: { value?: string | null }) {
  return value ? <time dateTime={value}>{seoulTime.format(new Date(value))} KST</time> : <span className="text-zinc-500">미확인</span>;
}

export default async function HealthPage() {
  const rows = await loadPostCloseStatus();
  const runs = listIngestRuns(getDb(), 40);
  const lastSuccess = runs.find(run => run.status === "ok");
  return (
    <div>
      <PageHeader
        title="수집 상태"
        description="장후 자료의 게시 상태와 시세 수집 이력을 확인합니다."
      />
      <section id="post-close-status" aria-labelledby="post-close-heading" className="mb-8 scroll-mt-4">
        <h2 id="post-close-heading" className="mb-3 text-lg font-semibold">장후 자료 게시 상태</h2>
        <ul className="space-y-3">
          {rows.map(row => {
            const { label, color } = stateLabels[row.status];
            return <li key={row.id} className="rounded-xl border border-white/10 bg-[#151a22] px-4 py-3.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold">{row.label}</h3>
                  <p className="mt-0.5 text-xs text-zinc-400">{row.basis}</p>
                </div>
                <span className={`rounded-md border px-2 py-1 text-xs font-medium ${color}`}>{label}</span>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:grid-cols-[1fr_1fr_1.5fr]">
                <div><dt className="text-zinc-400">확인 대상일</dt><dd className="mt-1 tabular-nums">{row.expectedDate ?? "미확인"}</dd></div>
                <div><dt className="text-zinc-400">최신 게시 기준일</dt><dd className="mt-1 tabular-nums">{row.publishedDate ?? "미확인"}</dd></div>
                <div className="col-span-2 sm:col-span-1">
                  <dt className="text-zinc-400">{row.id === "sectors" ? "자료 갱신" : "원본 갱신"}</dt>
                  <dd className="mt-1 tabular-nums"><StatusTime value={row.updatedAt} /></dd>
                  {row.collectedAt && row.collectedAt !== row.updatedAt && <dd className="mt-1 text-zinc-400">수집 <StatusTime value={row.collectedAt} /></dd>}
                </div>
              </dl>
              <p className="mt-3 text-xs leading-relaxed text-zinc-300">{row.detail}</p>
            </li>;
          })}
        </ul>
      </section>
      <h2 className="mb-2 text-lg font-semibold">시세 수집 이력</h2>
      <p className="mb-3 text-xs text-zinc-400">서버 수집이 실패하면 마지막 저장 가격을 유지합니다.</p>
      <DataFreshness basis={lastSuccess?.startedAt} updatedAt={lastSuccess?.finishedAt}
        basisDetail="최근 성공한 수집의 시작" updateDetail="수집 완료" />
      <form
        action={async () => {
          "use server";
          await ingestQuotes(getDb());
          revalidatePath("/health");
        }}
      >
        <button type="submit" className="rounded-md bg-white/10 px-3 py-1.5 text-sm">지금 시세 수집</button>
      </form>
      <ul className="mt-6 space-y-2 text-sm">
        {runs.map((run) => (
          <li key={run.id} className="rounded-lg border border-white/10 px-3 py-2">
            <span className={run.status === "ok" ? "text-emerald-300" : "text-amber-300"}>{run.status}</span>
            <span className="mx-2 text-zinc-500">{run.source}</span>
            <span className="text-zinc-300">{run.message}</span>
            <div className="text-xs text-zinc-500">{run.finishedAt}</div>
          </li>
        ))}
      </ul>
      {!runs.length ? <p className="mt-4 text-sm text-zinc-500">아직 수집 기록이 없습니다.</p> : null}
    </div>
  );
}
