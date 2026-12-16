import { readFile, appendFile } from "node:fs/promises";
import { atomicJson } from "@/lib/atomic-json";
import { localDate, shiftDate } from "@/lib/market/market-hours";
import { changed, listChanges, type Filing } from "@/lib/financials/changes";
import { collectFinancials, corpCodes, savedCorpCodes, financialFromRows, financialPath, readFinancialPublication,
  reportRequests, dartRequest, DartApiError } from "@/lib/financials/source";
import { readValueBoard } from "@/lib/value-investing/board";
import { normalizeApiReport, type ApiAccount } from "@/lib/value-investing/dart-api";
import { normalizeDartReport } from "@/lib/value-investing/dart";
import { convertDart } from "@/lib/financials/dart-fx";
import { shiftUp, type Scope, type ValueReport } from "@/lib/value-investing/model";
import { validateValuePublication, readValuePublication } from "@/lib/value-investing/source";
import { loadPeerOriginal } from "@/lib/value-investing/peer-original";
import { createValueMarketCollector } from "@/lib/value-investing/market";

async function accounts(f:Filing,scope:Scope) {
  try {
    const response=await dartRequest("fnlttSinglAcntAll.json",{
      corp_code:f.corp,bsns_year:String(f.year),reprt_code:["","11013","11012","11014","11011"][f.quarter],fs_div:scope
    });
    const rows=response.list as ApiAccount[];
    if (!Array.isArray(rows) || !rows.length || rows.some(r=>r.rcept_no!==f.receipt || r.corp_code!==f.corp || (r.fs_div && r.fs_div!==scope)))
      throw Error("계정과 정기공시 접수번호 불일치");
    return rows;
  } catch(error) {
    if (error instanceof DartApiError && error.status==="013") return null;
    throw error;
  }
}

async function run() {
  const target=process.argv[2];
  if (target!=="kospi200" && target!=="kosdaq150" && target!=="research") throw Error("수집 대상 오류");
  const index=target==="research"?undefined:target;
  const now=new Date(), today=localDate(now.getTime());
  const key=process.env.DART_API_KEY?.trim();
  if(!key) throw Error("DART 인증 설정 필요");
  const path="data/financials/weekly-"+target+".json";
  const state=await readFile(path,"utf8").then(s=>JSON.parse(s)).catch(e=>{
    if(e.code!=="ENOENT") throw e;
    return null;
  });
  if(state && (state.target!==target || !state.through || state.through>today)) throw Error("주간 점검 기준일 오류");
  const from=shiftDate(state?.through ?? today,state?-2:-21);
  const board=await readValueBoard(index);
  if(!board?.stocks.length || (index && board.membership?.date!==board.marketDate)) throw Error("구성종목 기준일 확인 필요");
  const stocks=new Map(board.stocks.map(item=>[item.company.code,item]));
  const codes=await savedCorpCodes(now).catch(()=>corpCodes(false));
  const ids=new Map<string,string>();
  for(const code of stocks.keys()){
    if(!/^\d{8}$/.test(codes[code])) throw Error(code+" DART 고유번호 누락");
    ids.set(code,codes[code]);
  }
  const changes=await listChanges(ids,from,today,key);
  let health=index?await readFinancialPublication(financialPath(index)):null;
  if (index) {
    const known=new Map(health?.companies.map(c=>[c.code,c]));
    const roster=board.stocks.map(s=>s.company);
    const initial=roster.filter(c=>!known.get(c.code)?.reports.length).map(c=>c.code);
    if (initial.length) {
      health=await collectFinancials({universe:index,codes:initial,roster,onProgress:console.log});
      if(health.companies.some(c=>initial.includes(c.code) && (!c.reports.length || c.errors.length))) throw Error("신규 편입 종목 수집 미완료");
    }
    if (!health) throw Error("재무 저장본 없음");
    if(health.companies.some(c=>stocks.has(c.code) && c.corpCode!==ids.get(c.code))) throw Error("DART 기업 매핑 변경 확인 필요");
    if(health.companies.some(c=>!stocks.has(c.code))){
      health.companies=health.companies.filter(c=>stocks.has(c.code));
      health.membershipAt=board.publishedAt;
      health.membershipSource="일별 검증 지수 구성종목";
      health.publishedAt=new Date().toISOString();
      await atomicJson(financialPath(index),health);
    }
  }
  const companies=new Map(health?.companies.map(c=>[c.code,c]));
  const periods=reportRequests(now);
  const quote=await createValueMarketCollector(board.marketDate);
  const failures:string[]=[];
  let updated=0, healthCount=0, screenCount=0;
  for(const f of changes) {
    const item=stocks.get(f.code)!;
    const company=companies.get(f.code);
    const same=(r:{year:number;quarter:number})=>r.year===f.year && r.quarter===f.quarter;
    try {
      const updateHealth=company && (periods.some(same)||company.reports.some(same)) && changed(company.reports,f);
      const updateValue=!item.company.valuationExcluded && (item.data.reports.some(same) ||
        f.year>=Math.max(2024,Number(today.slice(0,4))-3)) && changed(item.data.reports,f);
      if (!updateHealth && !updateValue) continue;
      console.log(target,f.code,f.year+"Q"+f.quarter,f.receipt);
      const cfs=await accounts(f,"CFS");
      const ofs=(!cfs || updateValue)?await accounts(f,"OFS"):null;
      if(!cfs && !ofs) throw Error("DART 계정 미반영");
      if(updateHealth && company && health && index){
        const report=await financialFromRows((cfs??ofs)!,f.corp,f.year,f.quarter,cfs?"CFS":"OFS",now);
        company.reports=[...company.reports.filter(r=>!same(r)),report].sort((a,b)=>a.periodEnd.localeCompare(b.periodEnd));
        company.errors=company.errors.filter(e=>!e.startsWith(f.year+" Q"+f.quarter+":"));
        company.attemptedAt=health.publishedAt=new Date().toISOString();
        await atomicJson(financialPath(index),health);
        healthCount++;
      }
      if(updateValue){
        const reports:ValueReport[]=[];
        const warnings=[...item.data.warnings];
        const xml=await loadPeerOriginal(f.receipt,key);
        for (const [scope,raw] of [["CFS",cfs],["OFS",ofs]] as const){
          if(!raw){
            if(item.data.reports.some(r=>same(r)&&r.scope===scope)) throw Error(scope+" 기존 공시 범위 미확인");
            continue;
          }
          const converted=await convertDart(raw,f.year,f.quarter);
          if(converted.note) warnings.push(converted.note);
          reports.push(f.code===shiftUp.code?normalizeDartReport(raw,xml,f.year,f.quarter,scope,now):
            normalizeApiReport(converted.rows,f.corp,f.year,f.quarter,scope,now,converted.note?undefined:{xml,enrichNotes:true}));
        }
        const all=[...item.data.reports.filter(r=>!same(r)),...reports].sort((a,b)=>a.end.localeCompare(b.end)||a.scope.localeCompare(b.scope));
        const {periodQuotes}=await quote(item.company,all,item.data);
        const publishedAt=new Date().toISOString();
        const data=validateValuePublication({...item.data,reports:all,periodQuotes:{...item.data.periodQuotes,...periodQuotes},
          warnings:[...new Set(warnings)],publishedAt},f.code);
        if(f.code===shiftUp.code && !index){
          const prior=await readValuePublication();
          if(prior && prior.reports.some(r=>same(r)&&r.receipt>f.receipt)) throw Error("시프트업 공시 역행");
          await atomicJson("data/value-investing/shift-up.json",data);
        }
        item.data=data;
        board.publishedAt=publishedAt;
        await atomicJson("data/value-investing/"+(index??"board")+".json",board);
        screenCount++;
      }
      updated++;
    } catch(error){
      const msg=[f.code,f.receipt,error instanceof Error?error.message:"조회 오류"].join(" ");
      failures.push(msg);
      console.error(msg);
    }
  }
  if(index) await readFinancialPublication(financialPath(index));
  await readValueBoard(index);
  const summary=target+" "+from+" ~ "+today+" · 대상 "+stocks.size+"종목 · 공시 목록 "+changes.length+"건 · 변경 "+updated+"건 · 재무 "+healthCount+"건 · 가치투자 "+screenCount+"건 · 오류 "+failures.length+"건";
  console.log(summary);
  if(process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,summary+"\n");
  if(failures.length) throw Error("일부 변경 공시 미완료 · 다음 실행에서 재확인");
  // Advance only after both files are readable. On interruption recheck the same window.
  if(state?.through!==today) await atomicJson(path,{target,through:today});
}
run().catch(error=>{console.error(error instanceof Error?error.message:"수집 오류");process.exitCode=1});
