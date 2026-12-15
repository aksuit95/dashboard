import { parseAmount, type DartAccount } from "./parse";

type Quarter = 1 | 2 | 3 | 4;
type Row = DartAccount & { frmtrm_amount?: string; frmtrm_add_amount?: string };
let history: Promise<string> | undefined;
export function rates(csv: string, year: number, quarter: Quarter) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header !== "observation_date,DEXKOUS") throw new Error("FRED 환율 계열 불일치");
  const end = new Date(Date.UTC(year, quarter*3, 0)).toISOString().slice(0,10);
  const observations = new Map<string,number>();
  for (const line of lines) {
    const [day, raw] = line.split(",");
    if (!day.startsWith(year+"-") || day > end || !raw || raw === ".") continue;
    const value = Number(raw);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !(value > 0 && value < 100000) || observations.has(day)) throw new Error("FRED 환율 형식 오류");
    observations.set(day,value);
  }
  const days = [...observations.keys()].sort();
  const last = days.at(-1);
  if (!last || days.length < quarter*55 || Date.parse(end)-Date.parse(last)>5*86400000 ||
      days.some((day,i)=>Date.parse(day)-Date.parse(days[i-1] ?? year+"-01-01")>7*86400000)) throw new Error(end+" FRED 환율 관측 부족");
  return { date:last, close:observations.get(last)!, average:days.reduce((n,d)=>n+observations.get(d)!,0)/days.length, count:days.length };
}
export async function convertDart<T extends Row>(rows:T[], year:number, quarter:Quarter, csv?:string) {
  const statements = rows.filter(r=>["BS","CF","IS","CIS"].includes(r.sj_div));
  if (statements.every(r=>r.currency==="KRW")) return { rows };
  if (!statements.every(r=>r.currency==="USD")) throw new Error("혼합 또는 미지원 DART 통화");
  const data = csv ?? await (history ??= fetch("https://fred.stlouisfed.org/graph/fredgraph.csv?id=DEXKOUS",
    {signal:AbortSignal.timeout(30000)}).then(async r=>{
      if (!r.ok) throw new Error("FRED 환율 조회 실패");
      return r.text();
    }).catch(error=>{ history=undefined; throw error; }));
  const current = rates(data,year,quarter), prior = rates(data,year-1,quarter);
  const opening = rates(data,year-1,4), priorOpening = rates(data,year-2,4);
  const note = "USD 원문 · FRED DEXKOUS 분석용 원화 환산 추정치 · 잔액 "+current.date+" "+current.close+"원 · 누적 손익·현금흐름 연초부터 "+current.count+"일 평균 "+current.average.toFixed(4)+"원 · 기초 "+opening.close+"원 · 환율효과에 원화환산 차이 포함";
  function amount(raw:string|undefined, rate:number, diff:number|null=0) {
    const n = parseAmount(raw);
    if (n==null || diff==null) return "";
    const result = Math.round(n*rate+diff);
    if (!Number.isSafeInteger(result)) throw new Error("환산 금액 범위 오류");
    return String(result);
  }
  function effect(field:"thstrm_amount"|"frmtrm_amount", openingRate:number, period:typeof current) {
    const find = (part:string) => parseAmount(statements.find(r=>r.sj_div==="CF" && r.account_id.endsWith(part))?.[field]);
    const start = find("CashAndCashEquivalentsAtBeginningOfPeriodCf"), end = find("CashAndCashEquivalentsAtEndOfPeriodCf");
    if (start==null || end==null) return null;
    return end*(period.close-period.average)-start*(openingRate-period.average);
  }
  const delta = effect("thstrm_amount",opening.close,current);
  const priorDelta = effect("frmtrm_amount",priorOpening.close,prior);
  return { note, rows:statements.map(row=>{
    const balance = row.sj_div==="BS" || row.account_id.endsWith("CashAndCashEquivalentsAtEndOfPeriodCf");
    const beginning = row.account_id.endsWith("CashAndCashEquivalentsAtBeginningOfPeriodCf");
    const fx = row.account_id.endsWith("EffectOfExchangeRateChangesOnCashAndCashEquivalents");
    const rate = beginning?opening.close:balance?current.close:current.average, previous = beginning?priorOpening.close:balance?prior.close:prior.average;
    return {...row, currency:"KRW", thstrm_amount:amount(row.thstrm_amount,rate,fx?delta:0), thstrm_add_amount:amount(row.thstrm_add_amount,rate),
      frmtrm_amount:amount(row.frmtrm_amount,previous,fx?priorDelta:0), frmtrm_add_amount:amount(row.frmtrm_add_amount,previous)};
  }) as T[] };
}
