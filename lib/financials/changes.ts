import { dartFetch } from "@/lib/events/dart-earnings";
import { shiftDate } from "@/lib/market/market-hours";
import type { FinancialReport } from "./types";

export type Filing = { code:string; corp:string; receipt:string; year:number; quarter:FinancialReport["quarter"] };
type Row = { stock_code:string; corp_code:string; report_nm:string; rcept_no:string; rcept_dt:string };
type Report = Pick<FinancialReport,"year"|"quarter"|"receipt">;

export function changed(reports: Report[], filing:Filing) {
  const matches = reports.filter(r=>r.year===filing.year && r.quarter===filing.quarter);
  if (matches.some(r=>r.receipt>filing.receipt)) throw new Error("저장된 공시보다 오래된 접수번호");
  return !matches.length || matches.some(r=>r.receipt!==filing.receipt);
}

export function parseChanges(rows:Row[], codes:Map<string,string>, from:string, through:string) {
  const result = new Map<string,Filing>();
  for (const row of rows) {
    const code=row.stock_code;
    if (!codes.has(code)) continue;
    const m=row.report_nm.match(/(?:사업|반기|분기)보고서\s*\((\d{4})\.(03|06|09|12)\)$/);
    if (!m) continue;
    if (codes.get(code)!==row.corp_code || !/^\d{14}$/.test(row.rcept_no) ||
        !/^\d{8}$/.test(row.rcept_dt) || row.rcept_dt<from || row.rcept_dt>through)
      throw new Error(code+" DART 기업·접수번호·공시일 대조 실패");
    const year=Number(m[1]), quarter=Number(m[2])/3 as Filing["quarter"];
    const id=[code,year,quarter].join("-");
    const prior=result.get(id);
    if (!prior || prior.receipt<row.rcept_no)
      result.set(id,{code,corp:row.corp_code,year,quarter,receipt:row.rcept_no});
  }
  return [...result.values()];
}

// OpenDART limits searches without a corporation filter to three months.
export async function listChanges(codes:Map<string,string>, from:string, today:string, key:string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || from>today || shiftDate(from,0)!==from) throw Error("DART 조회 시작일 오류");
  const rows:Row[]=[];
  for (let day=from;day<=today;day=shiftDate(day,60)) {
    const until=shiftDate(day,59)<today?shiftDate(day,59):today;
    let total=1;
    for(let page=1;page<=total;page++) {
      const response=await dartFetch("list.json", { bgn_de:day.replaceAll("-",""), end_de:until.replaceAll("-",""),
        pblntf_ty:"A",last_reprt_at:"Y",page_count:"100",page_no:String(page) },key);
      const data=await response.json();
      if(data.status==="013" && page===1) break;
      if(data.status!=="000" || !Array.isArray(data.list) || !data.list.length || data.page_no!==page ||
          !Number.isInteger(data.total_page) || data.total_page<page || data.total_page>500 ||
          (page>1 && total!==data.total_page)) throw Error("DART 정기공시 목록 불완전 "+data.status);
      total=data.total_page;
      rows.push(...data.list);
    }
  }
  return parseChanges(rows,codes,from.replaceAll("-",""),today.replaceAll("-",""));
}
