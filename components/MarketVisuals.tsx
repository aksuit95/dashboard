"use client";
import { useState } from "react";
import type { AdrDay } from "@/lib/sources/adr-naver";

export function Distribution({ values }: { values: number[] }) {
  const bins = Array<number>(16).fill(0);
  const top = Math.max(1, ...values.map(Math.abs));
  values.forEach(
    (v) => bins[Math.min(15, Math.floor((Math.abs(v) * 16) / top))]++,
  );
  return (
    <span
      className="mk-bins"
      title="변동 폭의 절댓값을 16구간으로 나눈 종목 수 분포"
      aria-hidden
    >
      {bins.map((n, i) => (
        <i
          key={i}
          style={{
            height: n
              ? Math.max(5, (n / Math.max(...bins)) * 100) + "%"
              : "2px",
            opacity: n ? 1 : 0.24,
          }}
          title={
            ((i / 16) * top).toFixed(2) +
            "~" +
            (((i + 1) / 16) * top).toFixed(2) +
            "% · " +
            n +
            "종목"
          }
        />
      ))}
    </span>
  );
}
const colors = ["#53e2c0", "#a89bff"];
const pct = (v: number | null | undefined) =>
  v == null ? "—" : v.toFixed(2) + "%";
export function Breadth({ series }: { series: [AdrDay[], AdrDay[]] }) {
  const [range, setRange] = useState(63);
  const [hover, setHover] = useState<number | null>(null);
  const names = ["코스피", "코스닥"];
  const dates = [...new Set(series.flat().map((d) => d.date))]
    .sort()
    .slice(-range);
  if (!dates.length) return null;
  const lines = series.map((days) => {
    const map = new Map(days.map((d) => [d.date, d.value]));
    return dates.map((date) => map.get(date) ?? null);
  });
  const values = lines.flat().filter((v): v is number => v != null);
  const low = Math.floor((Math.min(80, ...values) - 2) / 10) * 10,
    high = Math.ceil((Math.max(120, ...values) + 2) / 10) * 10;
  const x = (i: number) => (i * 1000) / Math.max(1, dates.length - 1);
  const y = (v: number) => ((high - v) * 258) / (high - low) + 5;
  const index = Math.min(hover ?? dates.length - 1, dates.length - 1);
  return (
    <section className="mk-breadth">
      <div className="mk-duo">
        {series.map((days, i) => {
          const d = days.at(-1);
          if (!d) return null;
          const counts = [d.advancers, d.decliners, d.unchanged];
          return (
            <article key={i}>
              <h2>
                <i style={{ background: colors[i] }} />
                {names[i]} <small>{i ? "KOSDAQ" : "KOSPI"}</small>
              </h2>
              <strong>{pct(d.value)}</strong>
              <div className="mk-counts" aria-label="당일 종목 수">
                {counts.map((n, j) => (
                  <span key={j}>
                    {["상승", "하락", "보합"][j]}{" "}
                    <b>{n.toLocaleString("ko-KR")}</b>
                  </span>
                ))}
              </div>
              <div className="mk-ratio">
                {counts.map((n, j) => (
                  <i key={j} style={{ flex: n }} />
                ))}
              </div>
            </article>
          );
        })}
      </div>
      <article className="mk-plot">
        <div className="mk-plot-title">
          <h2>
            등락비율 추이 <small>ADR · 20일</small>
          </h2>
          <div>
            {[21, 63, 126, 252].map((n, i) => (
              <button
                key={n}
                aria-pressed={range === n}
                onClick={() => {
                  setRange(n);
                  setHover(null);
                }}
              >
                {["1개월", "3개월", "6개월", "1년"][i]}
              </button>
            ))}
          </div>
        </div>
        <div className="mk-legend">
          {dates[index]}
          {names.map((name, i) => (
            <span key={i} style={{ color: colors[i] }}>
              {name} <b>{pct(lines[i][index])}</b>
            </span>
          ))}
        </div>
        <div
          className="mk-graph"
          onPointerLeave={() => setHover(null)}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setHover(
              Math.max(
                0,
                Math.min(
                  dates.length - 1,
                  Math.round(
                    ((e.clientX - r.left) / r.width) * (dates.length - 1),
                  ),
                ),
              ),
            );
          }}
          tabIndex={0}
          role="slider"
          aria-label="거래일별 ADR 비교"
          aria-valuemin={1}
          aria-valuemax={dates.length}
          aria-valuenow={index + 1}
          aria-valuetext={
            dates[index] +
            " " +
            lines.map((line, i) => names[i] + " " + pct(line[index])).join(" ")
          }
          onKeyDown={(e) => {
            if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
              e.preventDefault();
              setHover(
                Math.max(
                  0,
                  Math.min(
                    dates.length - 1,
                    index + (e.key === "ArrowLeft" ? -1 : 1),
                  ),
                ),
              );
            }
          }}
        >
          <svg
            viewBox="0 0 1000 268"
            preserveAspectRatio="none"
            width="100%"
            height="100%"
          >
            {lines.map((line, i) => (
              <path
                key={i}
                d={line
                  .map((v, k) =>
                    v == null
                      ? ""
                      : (line[k - 1] == null ? "M" : "L") + x(k) + " " + y(v),
                  )
                  .join(" ")}
                stroke={colors[i]}
                strokeWidth="2.2"
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
            ))}
          </svg>
          {Array.from(
            { length: Math.round((high - low) / 10) + 1 },
            (_, i) => low + i * 10,
          )
            .filter((v) => high - low <= 80 || v % 20 === 0)
            .map((v) => (
              <div
                className={"mk-rule" + (v === 100 ? " mid" : "")}
                key={v}
                style={{ top: y(v) / 2.68 + "%" }}
              >
                <span>{v}%</span>
              </div>
            ))}
          {[0, 1, 2, 3, 4].map((j) => (
            <small
              key={j}
              style={{
                left: j * 25 + "%",
                transform: "translateX(-" + j * 25 + "%)",
              }}
            >
              {dates[Math.round((j * (dates.length - 1)) / 4)]
                .slice(5)
                .replace("-", ".")}
            </small>
          ))}
          <div className="mk-cursor" style={{ left: x(index) / 10 + "%" }} />
          {lines.map((line, i) => {
            const v = line[index];
            return v == null ? null : (
              <i
                key={i}
                style={{
                  background: colors[i],
                  left: x(index) / 10 + "%",
                  top: y(v) / 2.68 + "%",
                }}
              />
            );
          })}
        </div>
      </article>
    </section>
  );
}
