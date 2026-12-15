import { appendFileSync, readFileSync } from "node:fs";
import { reviewedCloseSession } from "../lib/market/reviewed-close-session";
import { krxCloseTime } from "../config/market-calendar";
import { atomicJson } from "../lib/atomic-json";
import { minerviniUniverseIds as indices, minerviniUniverses } from "../config/minervini";

function read(file: string) {
  try { return JSON.parse(readFileSync(file+".json","utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code==="ENOENT" || error instanceof SyntaxError) return {};
    throw error;
  }
}
export function closeNeeds(date:string, read:(file:string)=>any) {
  const time = krxCloseTime(date)+" KST";
  const sectors = read("data/sectors/board"), caps = read("data/valuation/market-caps");
  const byCode = read("data/sectors/market-caps").dates?.[date];
  const mini = read("data/minervini/board").snapshots;
  const series = read("data/sectors/index-daily").series;
  const adr = read("data/adr/board"), bars = read("data/index-technical/bars");
  const records = read("data/valuation/annual-estimates").records;
  const badMeta = (key:string) => {
    const meta = read("public/data/market-indicators-live/"+key+".meta");
    return meta.status !== "ok" || meta.asOf !== date;
  };
  const adrMissing = adr.asOf !== date || ["KOSPI","KOSDAQ"].some(k=>adr.markets?.[k]?.days?.at(-1)?.date!==date);
  const needed = {
    market_caps: caps.asOf!==date || caps.exchange!=="KRX" || caps.priceTime!==time || !caps.securities,
    value_investing:false, membership:false,
    investment_risk:read("data/investment-risk/closes").days?.at(-1)?.date!==date,
    stock_returns:read("data/stock-returns/board").asOf!==date,
    proxy_close:read("data/proxy-close/board").krAsOf!==date,
    minervini:false, adr:adrMissing,
    adr_output:adrMissing || ["adr_kospi","adr_kosdaq"].some(badMeta),
    cash_index:["kospi","kosdaq"].some(badMeta),
    sectors:sectors.latestDate!==date, sector_caps:!byCode,
    annual_estimates:!read("data/valuation/stocks").data?.stocks?.every(({code}:{code:string})=>
      records?.[code]?.some((p:{date:string})=>p.date===date)),
    sector_index:indices.some(k=>!(series?.[k]?.[date]?.close>0)),
    index_bars:bars.asOf!==date || ["kospi","kosdaq"].some(k=>bars.markets?.[k]?.at(-1)?.date!==date),
  };
  for (const key of ["board" as const,...indices]) {
    const board = read("data/value-investing/"+key);
    const stocks = board.stocks ?? [];
    if (board.marketDate!==date || !stocks.length) needed.value_investing=true;
    const members = new Set<string>();
    for (const {company:{code},data} of stocks) {
      members.add(code);
      const quote = data.market;
      if (!quote || quote.date!==date || quote.exchange!=="KRX" || quote.priceTime!==time ||
          quote.close!==caps.closes?.[code] || quote.marketCap!==caps.values?.[code]) needed.value_investing=true;
    }
    if (key==="board") continue;
    const rows = sectors.snapshots?.[key]?.[date]?.rows ?? [];
    const scope = minerviniUniverses[key];
    const codes = new Set(rows.map((r:{code:string})=>r.code));
    if (codes.size<scope.minSize || codes.size>scope.maxSize || codes.size!==rows.length) needed.sectors=true;
    if (board.membership?.date!==date || members.size!==rows.length || members.size!==stocks.length) needed.membership=true;
    const snapshot = mini?.[key];
    const ranked = new Set(snapshot?.rows?.map((r:{code:string})=>r.code));
    if (snapshot?.asOf!==date || ranked.size!==rows.length) needed.minervini=true;
    for (const {code,price} of rows) {
      if (!members.has(code)) needed.membership=true;
      if (!ranked.has(code)) needed.minervini=true;
      if (!(price>0)) { needed.sectors=true; continue; }
      if (caps.closes?.[code]!==price || !(caps.values?.[code]>0) || caps.securities?.[code]?.market!==scope.market) needed.market_caps=true;
      if (byCode?.[code]?.close!==price || !(byCode?.[code]?.cap>0) || byCode[code].cap!==caps.values?.[code]) needed.sector_caps=true;
    }
  }
  needed.value_investing ||= needed.market_caps;
  needed.sector_caps ||= needed.sectors || needed.market_caps;
  needed.annual_estimates ||= needed.sectors;
  return needed;
}
async function main() {
  const date = process.env.CLOSE_SESSION || reviewedCloseSession();
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || date !== reviewedCloseSession()) throw Error("수집 도중 거래일 변경");
  const needed = closeNeeds(date,read);
  const missing = Object.entries(needed).filter(([,v])=>v).map(([k])=>k);
  console.log(date,"국내 종가 미완료",missing.join(", ")||"없음");
  if (process.argv.includes("--publish")) {
    await atomicJson("data/close-status.json",{version:1,date,missing});
    if (missing.length) process.exitCode=1;
  } else if (process.env.GITHUB_OUTPUT) {
    const outputs = {date,...needed};
    appendFileSync(process.env.GITHUB_OUTPUT,Object.entries(outputs).map(([k,v])=>k+"="+v+"\n").join(""));
  }
}
if (process.argv[1]?.endsWith("close-status.ts")) main().catch(error=>{console.error(error);process.exitCode=1});
