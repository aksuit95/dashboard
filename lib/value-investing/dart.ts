import { parseFinancialReport, type DartAccount } from "@/lib/financials/parse";
import type { Metric } from "@/lib/financials/types";
import { flowLabels, shiftUp, type AuditLine, type CashAdjustments, type FlowKey, type Scope, type SourceLine, type StatementFlow, type ValueReport } from "./model";

type ApiAccount = DartAccount & { frmtrm_amount?: string; frmtrm_add_amount?: string };
type Statement = AuditLine["statement"];
type Rows = string[][];
type Statements = Record<Statement, Rows>;
const clean = (value: string) => value.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const nameOf = (value: string) => value.replace(/\s*\(주\s*[\d,\s]+\)\s*$/, "").replace(/\s/g, "");

function rows(body: string): Rows {
  return Array.from(body.matchAll(/<TR\b[^>]*>([\s\S]*?)<\/TR>/gi), row =>
    Array.from(row[1].matchAll(/<(?:TD|TH|TE|TU)\b[^>]*>([\s\S]*?)<\/(?:TD|TH|TE|TU)>/gi), cell => clean(cell[1])));
}

function amount(raw?: string): number | null {
  const value = raw?.trim().replaceAll(",", "").replace(/^\((\d+)\)$/, "-$1");
  if (!value || !/^-?\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

const cashRowName = (value: string) => nameOf(value).replace(/^[\dIVXⅠ-Ⅻ().]+[.)]/i, "").replace(/\((?:주|주석)[\d,]+\)$/, "");
const noteAmount = (value?: string) => value === "-" || value === "—" ? 0 : amount(value);
const unitScale = (text: string) => {
  const unit = text.match(/단위\s*:\s*(백만원|천원|원)(?=\s|\)|$)/)?.[1];
  return unit === "백만원" ? 1_000_000 : unit === "천원" ? 1000 : unit === "원" ? 1 : null;
};

function cashReceiptName(value: string) {
  const name = cashRowName(value).replace(/^영업활동으로분류된/, "");
  if (/^이자(?:수익)?(?:의)?(?:수취|수입)(?:액)?(?:\(영업\))?$/.test(name)) return "이자수취";
  if (/^배당(?:금|수익)?(?:의)?(?:수취|수입)(?:액)?(?:\(영업\))?$/.test(name)) return "배당수취";
  return name;
}

function reconciledReceiptSign(operatingRows: Rows, total: number | null, column: number, receipt: string, printed: number, scale: number) {
  const cashNames = ["이자수취", "배당수취", "이자지급", "법인세납부"];
  const canonical = (row: string[]) => cashReceiptName(row[0] ?? "").replace(/^(이자|법인세)의(?=지급|납부)/, "$1");
  const generated = operatingRows.find(row => /^영업(?:활동)?(?:에서|으로부터)(?:창출된|발생한)현금(?:흐름)?$/.test(canonical(row)));
  const first = operatingRows.findIndex(row => cashNames.includes(canonical(row)));
  const direct = first < 0 ? [] : operatingRows.slice(first);
  const names = direct.map(canonical);
  const values = direct.map(row => amount(row[column]));
  const fromOperations = amount(generated?.[column]);
  if (total == null || fromOperations == null || names.length !== 4 || !cashNames.every(name => names.includes(name)) ||
      !values.every((n): n is number => n != null)) return Math.sign(printed);
  const tolerance = scale > 1 ? 3 : 0;
  const gap = total - fromOperations - values.reduce((sum, value) => sum + value, 0);
  if (Math.abs(gap) <= tolerance) return Math.sign(printed);
  const reversals = names.filter((name, i) => (name === "이자수취" || name === "배당수취") && values[i] !== 0 &&
    Math.abs(gap + 2 * values[i]) <= tolerance);
  return reversals.length === 1 ? Math.sign(printed) * (reversals[0] === receipt ? -1 : 1) : null;
}

function peerCashStatement(xml: string, scope: Scope, end: string) {
  const titles = Array.from(xml.matchAll(/<TITLE\b[^>]*>([^<]+)<\/TITLE>/g));
  const pattern = scope === "CFS" ? /^\d+-\d+\.\s*연결\s*현금흐름표$/ : /^\d+-\d+\.\s*(?:별도\s*)?현금흐름표$/;
  const index = titles.findIndex(title => pattern.test(title[1].trim()));
  if (index < 0) return null;
  const table = rows(xml.slice(titles[index].index, titles[index + 1]?.index));
  const header = table.slice(0, 7).flat().join(" ");
  const dates = Array.from(header.matchAll(/(\d{4})[./-]\s*(\d{1,2})[./-]\s*(\d{1,2})/g),
    ([, year, month, day]) => [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-"));
  if (!dates.includes(end)) return null;
  const scale = unitScale(header);
  return scale ? { table, dates, scale } : null;
}

/** Match OpenDART magnitudes to the printed operating cash-flow signs. */
export function peerOperatingCashRows(xml: string, scope: Scope, end: string) {
  const statement = peerCashStatement(xml, scope, end);
  if (!statement) return null;
  const { table, dates, scale } = statement;
  const start = table.findIndex(row => /^영업활동.*현금흐름$/.test(cashRowName(row[0] ?? "")));
  const stop = table.findIndex((row, i) => i > start && /^(?:재무|투자)활동.*현금흐름$/.test(cashRowName(row[0] ?? "")));
  if (start < 0 || stop < 0) return null;
  const operatingRows = table.slice(start + 1, stop);
  const priorEnd = String(Number(end.slice(0, 4)) - 1) + end.slice(4);
  return (label: string, api: number, prior: boolean) => {
    if (prior && !dates.includes(priorEnd)) return null;
    const column = prior ? 2 : 1;
    const receipt = cashReceiptName(label);
    const matches = operatingRows.filter(row => cashReceiptName(row[0] ?? "") === receipt)
      .map(row => amount(row[column]))
      .filter((n): n is number => n != null && Math.abs(Math.abs(n * scale) - Math.abs(api)) <= scale / 2);
    const signs = new Set(matches.map(Math.sign));
    if (signs.size !== 1 || matches[0] === 0) return null;
    const sign = reconciledReceiptSign(operatingRows, amount(table[start][column]), column, receipt, matches[0], scale);
    return sign == null ? null : sign * Math.abs(api);
  };
}

export function peerCashOutflows(xml: string, scope: Scope, end: string) {
  const statement = peerCashStatement(xml, scope, end);
  if (!statement) return null;
  const { table, dates, scale } = statement;
  const sections = table.map((row, i) => /^(?:재무|투자|영업)활동(?:으로인한|에서발생한)?(?:순)?현금흐름$/.test(cashRowName(row[0] ?? "")) ? i : -1).filter(i => i >= 0);
  const financing = sections.find(i => /^재무/.test(cashRowName(table[i][0])));
  if (financing == null || sections.length !== 3) return null;
  const ending = sections.find(i => i > financing) ?? table.findIndex((row, i) =>
    i > financing && /^(?:현금(?:및현금성자산)?에대한|외화|환율|현금(?:및현금성자산)?(?:의)?(?:순|증감|증가|감소|환율))/.test(cashRowName(row[0] ?? "")));
  if (ending <= financing + 1) return null;
  const financingRows = table.slice(financing + 1, ending).map(row => ({ row, name: cashRowName(row[0] ?? "") }));
  const treasury = /^(?:자기주식|자사주)(?:의)?취득(?:으로인한현금(?:의)?유출|액)?$/;
  const dividend = /^(?:(?:연차|중간|분기)?배당금?(?:의)?지급(?:액)?|지배기업(?:의)?소유주(?:에대한배당금|에게지급된배당금,?재무활동))$/;
  return (kind: "buybacks" | "dividends", prior: boolean, total: number | null, otherDividend: boolean) => {
    if (prior && !dates.includes(String(Number(end.slice(0, 4)) - 1) + end.slice(4))) return null;
    const column = prior ? 2 : 1;
    const own = kind === "buybacks" ? treasury : dividend;
    const exact = financingRows.filter(({name}) => own.test(name));
    if (exact.length === 1 && noteAmount(exact[0].row[column]) === 0) return 0;
    if (exact.length > 1 || total == null || (kind === "dividends" && otherDividend)) return null;
    const printed = noteAmount(table[financing][column]);
    if (printed == null || Math.abs(printed * scale - total) > scale / 2) return null;
    const subtotalKind = /^재무활동(?:으로부터의|으로인한|으로부터발생한)?현금(유입|유출)(?:액)?$/;
    const withAmounts = financingRows.filter(({name, row}) => name && row.length > 1);
    const lines = withAmounts.filter(({name}) => !subtotalKind.test(name));
    const values = lines.map(({row}) => noteAmount(row[column]) ?? (row[column] === "" ? 0 : null));
    if (!values.every((value): value is number => value != null)) return null;
    const other = (name: string) => /기타.*(?:재무활동|현금유출|금융부채.*순증감)/.test(name) && !(/현금유입액?$/.test(name) && !name.includes("유출"));
    const ambiguous = kind === "buybacks" ? /(?:자기주식|자사주)(?!의?처분)|주식(?:의)?상환|상환우선주(?:의)?상환|신탁계약|연결자본거래/ : /배당|이익분배/;
    if (lines.some(({name}, i) => values[i] !== 0 && !own.test(name) &&
      (other(name) || (ambiguous.test(name) && !(kind === "dividends" && /비지배/.test(name)))))) return null;
    if (kind === "dividends" && table.some(row => dividend.test(cashRowName(row[0] ?? "")) && !financingRows.some(line => line.row === row))) return null;
    const subtotal = lines.findIndex(({name}) => /^리스부채(?:의)?상환$/.test(name));
    const splitLease = subtotal >= 0 && /^유동성리스부채(?:의)?상환$/.test(lines[subtotal + 1]?.name ?? "") &&
      /^리스부채(?:의)?상환$/.test(lines[subtotal + 2]?.name ?? "") &&
      Math.abs(values[subtotal] - values[subtotal + 1] - values[subtotal + 2]) <= (scale === 1 ? 0 : 1);
    let sum = values.reduce((a, b, i) => a + (splitLease && i === subtotal ? 0 : b), 0);
    let flipped: { row: string[]; name: string }[] = [];
    const out = withAmounts.findIndex(({name}) => subtotalKind.exec(name)?.[1] === "유출");
    if (out > 0) {
      const before = withAmounts.slice(0, out);
      const after = withAmounts.slice(out + 1);
      const inflow = before.find(({name}) => subtotalKind.exec(name)?.[1] === "유입");
      const outTotal = noteAmount(withAmounts[out].row[column]);
      const inTotal = inflow ? noteAmount(inflow.row[column]) : null;
      const outValues = after.map(line => values[lines.indexOf(line)]);
      const inValues = before.filter(line => line !== inflow).map(line => values[lines.indexOf(line)]);
      const total = (values: number[]) => values.reduce((a,b) => a+b, 0);
      const matches = (items: number[], expected: number) => Math.abs(total(items) - expected) <= (scale === 1 ? 0 : (items.length + 1) / 2);
      if (outTotal != null && outTotal < 0 && inTotal != null && inTotal >= 0 && matches(inValues, inTotal) &&
        outValues.every(value => value >= 0) && matches(outValues, -outTotal)) {
        sum = inTotal + outTotal;
        flipped = after;
      }
    }
    if (Math.abs(sum - printed) > (scale === 1 ? 0 : (values.length + 1) / 2)) return null;
    const paid = exact.length ? values[lines.indexOf(exact[0])] * (flipped.includes(exact[0]) ? -1 : 1) : 0;
    return paid != null && paid <= 0 ? Math.abs(paid) * scale : null;
  };
}

export function peerOperatingReceipts(xml: string, scope: Scope, end: string, prior: boolean, cfo: number | null) {
  const statement = peerCashStatement(xml, scope, end);
  if (cfo == null || !statement || (prior && !statement.dates.includes(String(Number(end.slice(0, 4)) - 1) + end.slice(4)))) return null;
  const { table, scale } = statement;
  const column = prior ? 2 : 1;
  const start = table.findIndex(row => /^영업활동.*현금흐름$/.test(cashRowName(row[0] ?? "")));
  const stop = table.findIndex((row, i) => i > start && /^(?:재무|투자)활동.*현금흐름$/.test(cashRowName(row[0] ?? "")));
  if (start < 0 || stop < 0) return null;
  const op = table.slice(start + 1, stop);
  const printedCfo = amount(table[start][column]);
  const first = op.findIndex(row => directCash.test(cashReceiptName(row[0] ?? "")));
  if (first < 0 || printedCfo == null || Math.abs(printedCfo * scale - cfo) > scale / 2) return null;
  const exact = (pattern: RegExp) => {
    const lines = op.slice(0,first).filter(row => pattern.test(n(row[0] ?? "")));
    return lines.length === 1 ? amount(lines[0][column]) : null;
  };
  let generated = exact(generatedCash);
  if (generated == null) {
    const components = [exact(netIncome),exact(reconciliation),exact(workingCapital)];
    if (components.every((value): value is number => value != null)) generated = components.reduce((sum,value) => sum + value, 0);
  }
  if (generated == null) return null;
  const values = { interestReceived: 0, dividendReceived: 0 };
  let sum = generated;
  for (const row of op.slice(first)) {
    const label = cashReceiptName(row[0] ?? "");
    const printed = noteAmount(row[column]) ?? (row[column] === "" && directCash.test(label) ? 0 : null);
    if (printed == null || (printed !== 0 && !directCash.test(label))) return null;
    if (label === "이자수취") values.interestReceived += printed * scale;
    if (label === "배당수취") values.dividendReceived += printed * scale;
    sum += printed;
  }
  return Math.abs(sum - printedCfo) <= (scale === 1 ? 0 : (op.length - first + 2) / 2) ? { ...values, generated: generated * scale } : null;
}

export function peerIntangibleCashPurchase(xml: string, scope: Scope, end: string, prior: boolean, investing: number | null) {
  const statement = peerCashStatement(xml, scope, end);
  if (!statement || investing == null || (prior && !statement.dates.includes(String(Number(end.slice(0, 4)) - 1) + end.slice(4)))) return null;
  const { table, scale } = statement;
  const column = prior ? 2 : 1;
  const start = table.findIndex(row => /^투자활동.*현금흐름$/.test(cashRowName(row[0] ?? "")));
  const stop = table.findIndex((row, index) => index > start && /^(?:영업|재무)활동.*현금흐름$/.test(cashRowName(row[0] ?? "")));
  if (start < 0 || stop <= start + 1) return null;
  const printed = amount(table[start][column]);
  if (printed == null || Math.abs(printed * scale - investing) > scale / 2) return null;
  const cashPurchase = /^무형자산(?:의)?취득(?:액|으로인한현금(?:의)?유출)?$/;
  const lines = table.slice(start + 1, stop).filter(row => row.length > 1 &&
    !/^투자활동.*현금(?:유입|유출)(?:액)?$/.test(cashRowName(row[0] ?? "")));
  const entries = lines.map(row => ({ name: cashRowName(row[0] ?? ""),
    value: noteAmount(row[column]) ?? (row[column] === "" ? 0 : null) }));
  if (entries.some(({ value }) => value == null)) return null;
  const sum = entries.reduce((total, { value }) => total + (value ?? 0), 0);
  if (Math.abs(sum - printed) > (scale === 1 ? 0 : (entries.length + 1) / 2)) return null;
  const matches = entries.filter(({ name }) => cashPurchase.test(name));
  if (matches.length === 1 && matches[0].value! <= 0) return Math.abs(matches[0].value!) * scale;
  const ambiguous = /무형자산.*(?:선급|구입|매입|취득|증가)|(?:선급|개발비|소프트웨어).*취득|기타.*(?:투자활동|투자자산|비금융자산|비유동자산|현금.*(?:감소|유출))|유형.*무형|유무형/;
  return !matches.length && entries.every(({ name, value }) => value! >= 0 || !ambiguous.test(name)) ? 0 : null;
}

function peerNoteSection(xml: string, scope: Scope) {
  const titles = Array.from(xml.matchAll(/<TITLE\b[^>]*>([^<]+)<\/TITLE>/g));
  const start = titles.find(title => (scope === "CFS" ? /^\d+\.\s*연결\s*재무제표\s*주석$/ : /^\d+\.\s*(?:별도\s*)?재무제표\s*주석$/).test(title[1].trim()));
  if (!start) return "";
  const end = titles.find(title => title.index! > start.index! &&
    (scope === "CFS" ? /^4\.\s*(?:별도\s*)?재무제표$/ : /^6\.\s*배당에 관한 사항/).test(title[1].trim()));
  return end ? xml.slice(start.index, end.index) : "";
}

export function peerNoteTables(xml: string, scope: Scope) {
  const notes = peerNoteSection(xml, scope);
  return Array.from(notes.matchAll(/<TABLE\b[^>]*>[\s\S]*?<\/TABLE>/gi), table => {
    const context = clean(notes.slice(Math.max(0, table.index! - 400), table.index)).slice(-150);
    const columns = /금융부채의범주별공시/.test(nameOf(context)) ? Array.from(table[0].matchAll(/<TR\b[^>]*>([\s\S]*?)<\/TR>/gi), row =>
      Array.from(row[1].matchAll(/<(?:TD|TH|TE|TU)\b([^>]*)>([\s\S]*?)<\/(?:TD|TH|TE|TU)>/gi), cell => ({
        label: clean(cell[2]), width: Number(cell[1].match(/\bCOLSPAN="(\d{1,2})"/i)?.[1] ?? 1),
      })).flatMap(({label,width}) => Array.from({length: width}, () => label))) : undefined;
    return { rows: rows(table[0]), context, ...(columns && { columns }) };
  });
}

export function reportsZeroCashDividends(xml: string) {
  return rows(xml).some(row => /^현금배당금총액/.test(nameOf(row[0] ?? "")) && row.length === 4 &&
    row.slice(1).every(cell => cell === "-" || amount(cell) === 0));
}

export function intangibleOnlyAmortized(tables: ReturnType<typeof peerNoteTables>, prior: boolean, annual: boolean) {
  const period = prior ? (annual ? "전기" : "전분기|전반기") : (annual ? "당기" : "당분기|당반기");
  const samePeriod = new RegExp(`(?:${period})\\s*\\(단위\\s*:\\s*(?:천원|원)\\)\\s*$`);
  return tables.some(table => {
    if (!samePeriod.test(table.context)) return false;
    const amounts = table.rows.flatMap(([label, ...cells]) => {
      const total = amount(cells.at(-1));
      return total == null ? [] : [{ label: nameOf(label), total }];
    });
    if (amounts.length !== 3) return false;
    const [opening, amortization, closing] = amounts;
    return /^기초(?:의)?영업권이외의무형자산$/.test(opening.label) &&
      /^(?:기타)?(?:무형자산)?상각비,영업권이외의무형자산$/.test(amortization.label) &&
      /^기말(?:의)?영업권이외의무형자[산신]$/.test(closing.label) &&
      amortization.total <= 0 && opening.total + amortization.total === closing.total;
  });
}

/** The accumulated profit and operating cash subtotal must independently match the filing API. */
export function peerCashAdjustments(tables: ReturnType<typeof peerNoteTables>, profit: number | null, generated: number | null): CashAdjustments | null {
  if (profit == null || generated == null) return null;
  const found: CashAdjustments[] = [];
  for (const table of tables) {
    const unit = table.context.match(/단위\s*:\s*(백만원|천원|원)\s*\)?$/)?.[1];
    if (!unit) continue;
    const scale = unit === "백만원" ? 1_000_000 : unit === "천원" ? 1000 : 1;
    const lines = table.rows.flatMap(row => {
      const won = amount(row.at(-1));
      const label = row.length >= 2 ? row.at(-2) : undefined;
      return won == null || !label ? [] : [{ label, won: won * scale }];
    });
    const from = lines.findIndex(row => /^(?:당기|당분기|분기|반기)?순(?:이익(?:\(손실\))?|손익|손실)$/.test(nameOf(row.label)) &&
      Math.abs(row.won - profit) <= scale / 2);
    const to = lines.findIndex((row, i) => i > from && /^영업(?:활동)?(?:에서|으로부터)(?:창출된|발생한)현금(?:흐름)?$/.test(nameOf(row.label)) &&
      Math.abs(row.won - generated) <= scale / 2);
    if (from < 0 || to <= from) continue;
    const entries = lines.slice(from + 1, to);
    const n = (row: SourceLine) => nameOf(row.label).replace(/[·ㆍ]/g, "");
    const subtotal = entries.findIndex(row => /순(?:이익|손익|손실)(?:조정을위한|에대한조정).*가감|^(?:비현금항목|손익|수익비용)조정(?:합계)?$/.test(n(row)));
    const working = entries.findIndex(row => /^(?:영업활동으로인한)?(?:영업)?(?:자산및?부채|자산부채|운전자본)의?(?:변동|증감)(?:합계)?$/.test(n(row)));
    const change = working >= 0 ? working : entries.findIndex(row => /(?:채권|채무|재고|미수금|미지급금)의(?:감소|증가)/.test(n(row)));
    if (change < 0) continue;
    const adjustment = entries.slice(subtotal < 0 ? 0 : subtotal + 1, change);
    const workingLines = entries.slice(change + Number(working >= 0));
    const sum = (items: SourceLine[]) => items.reduce((total, item) => total + item.won, 0);
    const tolerance = Math.max(1, scale * (entries.length + 2) / 2);
    const depreciation = adjustment.filter(row => /감가상각|무형자산(?:의)?상각/.test(n(row)));
    if (!depreciation.length || (subtotal >= 0 && Math.abs(sum(adjustment) - entries[subtotal].won) > tolerance) ||
      (working >= 0 && Math.abs(sum(workingLines) - entries[working].won) > tolerance) ||
      Math.abs(profit + sum(adjustment) + sum(workingLines) - generated) > tolerance) continue;
    found.push({ depreciation: sum(depreciation),
      other: sum(adjustment.filter(row => !/감가상각|무형자산(?:의)?상각|법인세|이자수익|이자비용|배당수익/.test(n(row)))),
      workingCapital: working >= 0 ? entries[working].won : sum(workingLines.filter(row => /증가|감소|퇴직금.*지급/.test(n(row)))),
      rows: [...adjustment, ...workingLines],
    });
  }
  return found.length === 1 ? found[0] : null;
}


type CashBridge = {
  profit: number | null; pretax: number | null; generated: number | null;
  noncash: number | null; working: number | null; cfo: number | null;
};
const netIncome = /^(?:(?:당기|당분기|당반기|분기|반기))?순(?:이익(?:\(손실\))?|손익|손실)$/;
const pretaxIncome = /^(?:법인세(?:비용|차감전|비용차감전)?차감전|세전)(?:계속영업)?(?:순)?(?:이익(?:\(손실\))?|손익|손실)$/;
const generatedCash = /^(?:영업(?:활동)?(?:에서|으로부터)(?:창출된|발생한|유출된|유입된)현금(?:흐름)?|영업활동현금창출액)(?:합계)?(?:\([\d+]+\))?$/;
const reconciliation = /^(?:(?:당기|당분기|분기|반기)?순(?:이익|손익|손실)(?:\(손실\))?.*(?:위한가감|대한조정)|(?:(?:손익|수익비용|비현금(?:항목)?)(?:의)?)?조정(?:항목|사항|내역|액)?)(?:합계|소계|계)?$/;
const workingCapital = /^(?:영업활동(?:으로인한|관련된)?|영업)?(?:순)?(?:운전자본|자산(?:및|과|·)?부채)(?:의)?(?:변동|증감|증가\(감소\)|감소\(증가\)|조정)(?:으로인한)?(?:합계|소계|계)?$/;
const excludedAdjustments = /법인세|이자수익|이자비용|배당(?:금)?수익/;
const depreciationLine = /감가상각|무형자산(?:의)?상각|^상각비/;
const noncashGroup = /^(?:현금(?:의)?(?:유출|유입)(?:이)?없는(?:비용|수익)(?:등)?의(?:가산|차감)(?:등)?|비용가산|수익차감)$/;
const n = (label: string) => cashRowName(label).replace(/[·ㆍ,:：]/g, "").replace(/\(\d+\)$/, "");
const sumLines = (lines: SourceLine[]) => lines.reduce((total, item) => total + item.won, 0);
const otherOperatingCash = /^(?:영업활동으로분류된기타(?:의)?현금유입|영업활동으로발생한현금)/;
const directCash = /^(?:배당(?:금)?수취|이자(?:수취|지급)|법인세(?:납부|지급|환급))|^(?:이자|법인세)의(?:지급|납부|환급)/;

function operatingParts(xml: string, scope: Scope, end: string, prior: boolean) {
  const statement = peerCashStatement(xml, scope, end);
  if (!statement || (prior && !statement.dates.includes(String(Number(end.slice(0, 4)) - 1) + end.slice(4)))) return null;
  const { table, scale } = statement;
  const start = table.findIndex(row => /^영업활동.*현금흐름$/.test(cashRowName(row[0] ?? "")));
  const stop = table.findIndex((row, index) => index > start && /^(?:재무|투자)활동.*현금흐름$/.test(cashRowName(row[0] ?? "")));
  if (start < 0 || stop <= start) return null;
  const column = prior ? 2 : 1;
  return { scale, rows: table.slice(start + 1, stop).map(row => [row[0], row[column] ?? ""]) };
}

function reconcileNote(lines: { label: string; won: number | null }[], scale: number, cash: CashBridge, inline = false): CashAdjustments | null {
  if (cash.profit == null) return null;
  const known = lines.flatMap(({label,won}) => won == null ? [] : [{label,won}]);
  const tolerance = scale === 1 ? 0 : scale * Math.max(2, (known.length + 2) / 2);
  const equal = (a: number | null | undefined, b: number | null | undefined, margin = tolerance) =>
    a != null && b != null && Math.abs(a - b) <= margin;
  const basePosition = lines.findIndex(line => (netIncome.test(n(line.label)) && equal(line.won, cash.profit, scale)) ||
    (pretaxIncome.test(n(line.label)) && equal(line.won, cash.pretax, scale)));
  const base = basePosition >= 0 ? (pretaxIncome.test(n(lines[basePosition].label)) ? cash.pretax! : cash.profit) : cash.profit;
  const adjustmentPosition = lines.findIndex(line => reconciliation.test(n(line.label)) || noncashGroup.test(n(line.label)));
  const wcPosition = lines.findIndex(line => workingCapital.test(n(line.label)));
  if (adjustmentPosition < 0 || wcPosition <= adjustmentPosition) return null;
  const last = lines.at(-1);
  const closingTotal = last && /^합계$/.test(n(last.label)) ? last : undefined;
  const generated = lines.find(line => generatedCash.test(n(line.label)))?.won ?? closingTotal?.won;
  const bridge = cash.generated ?? generated ?? (cash.noncash == null || cash.working == null ? null : base + cash.noncash + cash.working);
  if (bridge == null || (generated != null && !equal(generated, bridge, scale))) return null;
  if (basePosition < 0 && cash.generated == null && (cash.noncash == null || cash.working == null)) return null;
  if (inline && cash.generated == null && generated != null && cash.noncash == null && cash.cfo != null) return null;
  const unrelated = (line: {label: string}) => line === closingTotal || netIncome.test(n(line.label)) ||
    pretaxIncome.test(n(line.label)) || generatedCash.test(n(line.label));
  const detail = lines.slice(adjustmentPosition + 1, wcPosition).filter(line => !unrelated(line) && line.won != null) as SourceLine[];
  const workingLines = lines.slice(wcPosition + 1).filter(line => !unrelated(line) && line.won != null &&
    !directCash.test(cashReceiptName(line.label))) as SourceLine[];
  const adjustments = detail.filter(line => !noncashGroup.test(n(line.label)));
  const adjustTotal = sumLines(adjustments);
  const printedAdjust = lines[adjustmentPosition].won, printedWorking = lines[wcPosition].won;
  const firstGrouped = noncashGroup.test(n(lines[adjustmentPosition].label));
  const groupHeaders = [...(firstGrouped ? [lines[adjustmentPosition]] : []), ...detail.filter(line => noncashGroup.test(n(line.label)))];
  if (groupHeaders.length) {
    for (const header of groupHeaders) {
      if (header.won == null) continue;
      const start = lines.indexOf(header);
      const stop = lines.findIndex((line, index) => index > start && (noncashGroup.test(n(line.label)) || workingCapital.test(n(line.label))));
      const parts = lines.slice(start + 1, stop).filter((line): line is SourceLine=>line.won!=null&&!unrelated(line));
      if (!equal(sumLines(parts), header.won)) return null;
    }
  }
  const noncash = cash.noncash ?? (firstGrouped || printedAdjust === 0 ? adjustTotal : printedAdjust ?? adjustTotal);
  const wc = cash.working ?? (printedWorking === 0 ? null : printedWorking) ?? bridge - base - noncash;
  const working = equal(sumLines(workingLines), wc) ? workingLines :
    workingLines.filter(line => !otherOperatingCash.test(n(line.label)));
  const depreciation = adjustments.filter(line => depreciationLine.test(n(line.label)));
  if (!depreciation.length || !equal(adjustTotal, noncash) || !equal(sumLines(working), wc) || !equal(base + noncash + wc, bridge)) return null;
  const da = sumLines(depreciation);
  return { depreciation: da, other: noncash - da - sumLines(adjustments.filter(line => excludedAdjustments.test(n(line.label)))),
    workingCapital: wc, rows: [...adjustments, ...working] };
}

function reconcileNoncash(known: SourceLine[], scale: number, cash: CashBridge): CashAdjustments | null {
  if (cash.profit == null || cash.working == null || cash.generated == null) return null;
  const noncash = cash.noncash ?? cash.generated - cash.profit - cash.working;
  if (Math.abs(cash.profit + noncash + cash.working - cash.generated) > scale * 2) return null;
  const last = known.at(-1);
  if (!last || !(reconciliation.test(n(last.label)) || /^(?:합계|수익비용조정내역|순(?:이익|손익)조정|비현금항목의조정)$/.test(n(last.label))) ||
    Math.abs(last.won - noncash) > scale * (cash.noncash == null ? 0.5 : 3)) return null;
  const lines = known.slice(0, -1);
  if (!lines.some(line => depreciationLine.test(n(line.label))) ||
    Math.abs(sumLines(lines) - last.won) > (scale === 1 ? 0 : scale * (lines.length + 1) / 2)) return null;
  const depreciation = sumLines(lines.filter(line => depreciationLine.test(n(line.label))));
  return { depreciation, other: noncash - depreciation - sumLines(lines.filter(line => excludedAdjustments.test(n(line.label)))),
    workingCapital: cash.working, rows: lines };
}

function reconcileTrailingSubtotals(lines: SourceLine[], scale: number, cash: CashBridge): CashAdjustments | null {
  const adjusted = lines.findIndex(line => reconciliation.test(n(line.label)));
  const working = lines.findIndex(line => workingCapital.test(n(line.label)));
  const last = lines.at(-1);
  if (adjusted <= 0 || working <= adjusted + 1 || !last || cash.profit == null || cash.generated == null) return null;
  const lastLabel = n(last.label);
  const combined = /^당기순이익조정을위한가감과영업활동으로인한자산부채의변동의합계$/.test(lastLabel);
  if (working !== lines.length - 1 && (working !== lines.length - 2 || (!combined && !generatedCash.test(lastLabel)))) return null;
  const noncash = lines[adjusted].won, wc = lines[working].won;
  const adjustments = lines.slice(0,adjusted).filter(line=>!netIncome.test(n(line.label))&&!generatedCash.test(n(line.label)));
  const changes = lines.slice(adjusted+1,working);
  const matches = (actual: number, expected: number, width: number) => Math.abs(actual-expected) <= (scale === 1 ? 0 : scale * width / 2);
  if ((combined && !matches(noncash + wc,last.won,3)) ||
    (generatedCash.test(lastLabel) && !matches(last.won,cash.generated,1)) ||
    !matches(cash.profit + noncash + wc,cash.generated,2) ||
    !matches(sumLines(adjustments),noncash,adjustments.length + 1) || !matches(sumLines(changes),wc,changes.length + 1) ||
    (cash.working != null && !matches(wc,cash.working,1)) || (cash.noncash != null && !matches(noncash,cash.noncash,1))) return null;
  const depreciation = adjustments.filter(line=>depreciationLine.test(n(line.label)));
  if (!depreciation.length) return null;
  const da=sumLines(depreciation);
  return { depreciation: da, other: noncash - da - sumLines(adjustments.filter(line => excludedAdjustments.test(n(line.label)))),
    workingCapital: cash.working ?? wc, rows: [...adjustments,...changes] };
}

function reconcileOperatingGroups(raw: Rows, scale: number, cash: CashBridge): CashAdjustments | null {
  const lines = raw.flatMap(([label, text]) => {
    const won = noteAmount(text);
    return label && won != null ? [{ label, won: won * scale }] : [];
  });
  const base = lines.find(line => netIncome.test(n(line.label)));
  if (base == null || cash.profit == null || cash.cfo == null || Math.abs(base.won - cash.profit) > scale / 2) return null;
  const first = lines.findIndex(line => noncashGroup.test(n(line.label)) && /가산/.test(n(line.label)));
  const second = lines.findIndex(line => noncashGroup.test(n(line.label)) && /차감/.test(n(line.label)));
  const wc = lines.findIndex(line => workingCapital.test(n(line.label)));
  if (first < 0 || second < 0 || wc <= Math.max(first, second)) return null;
  const boundaries = [Math.min(first, second), Math.max(first, second), wc];
  const adjustments = [];
  for (let i = 0; i < 2; i++) {
    const details = lines.slice(boundaries[i] + 1, boundaries[i + 1]);
    if (Math.abs(sumLines(details) - lines[boundaries[i]].won) > (scale === 1 ? 0 : scale * (details.length + 1) / 2)) return null;
    adjustments.push(...details);
  }
  const working = lines.slice(wc + 1).filter(line => !directCash.test(cashReceiptName(line.label)) && !otherOperatingCash.test(n(line.label)));
  const receipts = lines.slice(wc + 1).filter(line => directCash.test(cashReceiptName(line.label)));
  const noncash = lines[first].won + lines[second].won;
  if (Math.abs(sumLines(working) - lines[wc].won) > (scale === 1 ? 0 : scale * (working.length + 1) / 2) ||
    Math.abs(base.won + noncash + lines[wc].won + sumLines(receipts) - cash.cfo) > (scale === 1 ? 0 : scale * (receipts.length + 4) / 2)) return null;
  const depreciation = sumLines(adjustments.filter(line => depreciationLine.test(n(line.label))));
  return { depreciation, other: noncash - depreciation - sumLines(adjustments.filter(line => excludedAdjustments.test(n(line.label)))),
    workingCapital: lines[wc].won, rows: [...adjustments, ...working] };
}

export function detailedPeerCashAdjustments(tables: ReturnType<typeof peerNoteTables>, original: string | undefined,
  scope: Scope, end: string, prior: boolean, cash: CashBridge): CashAdjustments | null {
  const found: CashAdjustments[] = [];
  const splitNotes: CashAdjustments[] = [];
  const statement = original && operatingParts(original, scope, end, prior);
  if (statement) {
    const signed = (pattern: RegExp, api: number | null) => {
      const rows = statement.rows.filter(([label]) => pattern.test(n(label)));
      const printed = rows.length === 1 ? noteAmount(rows[0][1]) : null;
      return printed == null || (api != null && Math.abs(Math.abs(printed * statement.scale) - Math.abs(api)) > statement.scale / 2)
        ? api : printed * statement.scale;
    };
    cash = { ...cash, noncash: signed(reconciliation, cash.noncash), working: signed(workingCapital, cash.working) };
  }
  const tryRows = (raw: Rows, scale: number, columnFromEnd: number, inline = false) => {
    const lines = raw.flatMap(row => {
      const position = row.length - columnFromEnd;
      const label = row[position - 1];
      if (label) {
        const shown = noteAmount(row[position]);
        return [{ label, won: shown == null ? null : shown * scale }];
      }
      return row.length === 1 && row[0] ? [{ label: row[0], won: null }] : [];
    });
    const result = reconcileNote(lines, scale, cash, inline);
    if (result) found.push(result);
    else if (!inline) {
      const known = lines.filter((line): line is SourceLine => line.won != null);
      const split = reconcileTrailingSubtotals(known, scale, cash) ?? reconcileNoncash(known, scale, cash);
      if (split) splitNotes.push(split);
    }
  };
  for (const table of tables) {
    if (!table.rows.some(row => row.some(cell => cell.length <= 50 && depreciationLine.test(n(cell))))) continue;
    const opening = table.rows.slice(0, 3).flat().join(" ");
    const scale = unitScale(opening) ?? unitScale(table.context);
    if (!scale) continue;
    const currentPeriod = /당(?:분기|반기|기)(?!말)/.test(opening);
    const comparablePeriod = /전(?:분기|반기|기)(?!말)/.test(opening);
    if (currentPeriod && comparablePeriod) tryRows(table.rows, scale, prior ? 1 : 2);
    else {
      const period = table.context.match(/(당분기|당반기|당기|전분기|전반기|전기)\s*\(단위[^)]*\)\s*$/)?.[1];
      if (period && period.startsWith("전") !== prior) continue;
      tryRows(table.rows, scale, 1);
    }
  }
  if (statement) {
    tryRows(statement.rows, statement.scale, 1, true);
    const groups = reconcileOperatingGroups(statement.rows, statement.scale, cash);
    if (groups) found.push(groups);
  }
  const groups = new Map((found.length ? found : splitNotes).map(item => [[item.depreciation, item.other, item.workingCapital].join(":"), item]));
  return groups.size === 1 ? groups.values().next().value ?? null : null;
}

/** Deposit carrying amounts only. Do not include loans, hedges or a broad other-assets total. */
export function peerFinancialProducts(tables: ReturnType<typeof peerNoteTables>) {
  const values = { short: new Set<number>(), long: new Set<number>() };
  const productNames = {
    short: /^(?:유동)?(?:단기금융(?:상품|자산|예치금|기관예치금)|단기성?(?:정기)?예금|현금성자산으로분류되지않는단기예금|금융기관예치금\(유동\))$/,
    long: /^(?:비유동)?(?:장기금융(?:상품|자산|예치금|기관예치금)|장기성?(?:정기)?예금|현금성자산으로분류되지않는장기예금|금융기관예치금\(비유동\))$/,
  };
  for (const { rows: raw, context } of tables) {
    const headers = raw.slice(0, 4);
    const headerText = headers.flat().filter(cell => cell.length < 120).join(" ");
    const scale = unitScale(headerText) ?? unitScale(context);
    if (!scale || /전(?:기|분기|반기)말\s*\(단위[^)]*\)\s*$/.test(context)) continue;
    if (!/당(?:기|분기|반기)말/.test(headerText + " " + context) ||
      /사용이제한|담보로제공|공정가치측정에사용/.test(nameOf(context))) continue;
    const periods = headers.find(row => row.some(c => /^당(?:기|분기|반기)말$/.test(nameOf(c))) &&
      row.some(c => /^전(?:기|분기|반기)말$/.test(nameOf(c))));
    const classes = headers.find(row => row.some(c => /^(?:상각후원가(?:로)?측정(?:하는)?금융자산|상각후원가측정금융자산|장부금액합계|장부금액)$/.test(n(c))));
    const carrying = /기타금융자산(?:에대한|의)공시(?:당분기말|당반기말|당기말)\(단위:/.test(nameOf(context)) &&
      headers.some(row => /^(?:공시금액|장부금액합계)$/.test(n(row.at(-1) ?? "")));
    if (!periods && !classes && !carrying && !/기타금융자산의(?:내용|내역|공시)|금융기관예치금의(?:내용|내역|공시)/.test(nameOf(context))) continue;
    const heading = periods ?? classes;
    const col = heading?.findIndex(cell => periods ? /^당(?:기|분기|반기)말$/.test(n(cell))
      : /^(?:상각후원가(?:로)?측정(?:하는)?금융자산|장부금액합계|장부금액)$/.test(n(cell))) ?? -1;
    const width = !carrying && heading ? heading.slice(col).length : 1;
    for (const row of raw) {
      for (const name of ["short", "long"] as const) {
        const position = row.findIndex(cell => productNames[name].test(n(cell)));
        const valueColumn = row.length - width;
        if (position < 0 || valueColumn <= position) continue;
        let shown = noteAmount(row[valueColumn]);
        // The detailed gross/impairment grid may leave the net column blank for deposits with no impairment.
        if (shown == null && col >= 0 && /장부금액합계/.test(n(heading![col])) && valueColumn - position === 3 &&
          /^총장부금액$/.test(n(heading![col - 2] ?? "")) &&
          (!row[valueColumn - 1] || noteAmount(row[valueColumn - 1]) === 0)) shown = noteAmount(row[valueColumn - 2]);
        if (shown != null && shown >= 0) values[name].add(shown * scale);
      }
    }
  }
  return { short: values.short.size === 1 ? values.short.values().next().value ?? null : null,
    long: values.long.size === 1 ? values.long.values().next().value ?? null : null };
}

const debtName = /^(?:(?:단기|장기|장단기|유동성|유동|비유동|원화|외화)*(?:금융기관)?(?:차입금|차입부채)(?:\(사채(?:포함|제외)\))?(?:의(?:비)?유동성대체부분)?|(?:유동성|유동|비유동|단기|장기|일반|전환|교환|신주인수권부|전자단기)*사채|(?:유동|비유동|장기|단기)?차입금(?:및|과)사채|사채(?:및|과)차입금|기업어음)$/;
const leaseName = /^(?:유동성|유동|비유동|금융|단기|장기)?리스부채$/;

const allBorrowings = /^(?:총)?(?:차입금\(사채포함\)|차입금(?:및|과)사채|사채(?:및|과)차입금)(?:합계|총계)?$/;
const leaseTotalName = /^리스부채(?:의)?(?:합계|총계|장부금액)$/;

/** A zero must be stated for the whole balance in the selected period and scope. */
export function peerZeroFundingBalances(xml: string, scope: Scope, annual: boolean, tables: ReturnType<typeof peerNoteTables>) {
  const evidence: {loans:string|null;leases:string|null} = {loans:null,leases:null};
  const company = scope === "CFS" ? "(?:연결(?:회사|실체|기업|집단)|연결재무제표상)" : "(?:당사|회사|별도재무제표상)";
  const current = annual ? "(?:당기말|보고기간(?:종료일|말))" : "(?:당(?:분기|반기)말|보고기간(?:종료일|말))";
  const end = "(?:없습니다|존재하지않습니다|없음|해당사항없습니다|0원입니다)[.]?$";
  const subject = `^(?:전(?:분기|반기|기)말(?:및|과))?${current}(?:(?:및|과)전(?:분기|반기|기)말)?현재(?:${company}(?:의|가|는)?)?(?:보유한|인식한)?`;
  const loanStatement = new RegExp(subject + "(?:차입금(?:및사채|\\(사채포함\\))?|차입금과사채)(?:의)?(?:내역|잔액)?(?:은|는|이|가)" + end);
  const leaseStatement = new RegExp(subject + "(?:사용권자산(?:및|과))?리스부채(?:의)?(?:잔액|장부금액)?(?:은|는|이|가)" + end);
  for (const match of peerNoteSection(xml, scope).matchAll(/<(P|TD|TE|TU)\b[^>]*>([^<>]{4,800})<\/\1>/gi)) {
    for (const sentence of clean(match[2]).split(/(?<=\.)\s+/)) {
      const normalized = nameOf(sentence);
      if (loanStatement.test(normalized)) evidence.loans ??= sentence;
      if (leaseStatement.test(normalized)) evidence.leases ??= sentence;
    }
  }
  for (const table of tables) {
    const heading = table.context.slice(table.context.lastIndexOf(">") + 1);
    const title = nameOf(heading);
    const printedPeriod = annual ? /당기(?:말)?\(단위:/ : /당(?:분기|반기)말\(단위:/;
    if (!printedPeriod.test(title) || /만기분석|약정|공정가치측정|특수관계자|종속기업|부문별/.test(title)) continue;
    const isLoanNote = /^(?:차입금|사채및차입금|자본(?:관리|위험관리|조달비율))/.test(title);
    const isLeaseNote = /^리스부채(?:의|에대한|내역)/.test(title);
    const carryingTotal = (row:string[], pattern:RegExp) => row.length===2 && pattern.test(n(row[0])) && noteAmount(row[1])===0;
    if (isLoanNote) {
      const aggregate = table.rows.find(row => carryingTotal(row,allBorrowings));
      if (aggregate && !table.rows.some(row=>(allBorrowings.test(n(row[0]??""))||debtName.test(n(row[0]??"")))&&
        row.length===2&&(noteAmount(row[1])??0)>0))
        evidence.loans ??= `${heading} · ${aggregate.join(" ")}`;
    }
    if (isLeaseNote) {
      const aggregate = table.rows.find(row=>carryingTotal(row,leaseTotalName));
      const current = table.rows.find(row=>carryingTotal(row,/^유동(?:성)?리스부채$/));
      const noncurrent = table.rows.find(row=>carryingTotal(row,/^비유동리스부채$/));
      const hasPositive = table.rows.some(row=>row.length===2&&(leaseName.test(n(row[0]))||leaseTotalName.test(n(row[0])))&&(noteAmount(row[1])??0)>0);
      if (!hasPositive && (aggregate || (current && noncurrent))) {
        evidence.leases ??= `${heading} · ${(aggregate ? [aggregate] : [current,noncurrent]).map(row=>row!.join(" ")).join(" · ")}`;
      }
    }
  }
  for (const table of tables) {
    const heading=table.context.slice(table.context.lastIndexOf(">")+1);
    const period=annual?"당기":"당(?:분기|반기)";
    if (!new RegExp(`^재무활동에서(?:생기는|발생하는)부채의(?:조정|변동).*${period}\\(단위:`).test(nameOf(heading)))continue;
    const amounts = table.rows.findIndex(row=>/^(?:분기말|반기말|기말)(?:잔액|부채)?$/.test(n(row.at(-1)??""))&&
      row.some(cell=>/^기초(?:잔액|부채)?$/.test(n(cell))));
    if(amounts<0)continue;
    const closing=table.rows.slice(amounts+1).flatMap(row=>{
      const value=noteAmount(row.at(-1));
      const label=n(row.slice(0,-1).filter(cell=>cell&&noteAmount(cell)==null).at(-1)??"");
      return value==null||!label?[]:[{value,label}];
    });
    for(const [kind,whole,members] of [["loans",allBorrowings,debtName],["leases",/^리스부채$/,leaseName]] as const){
      const group=closing.filter(item=>members.test(item.label)||whole.test(item.label));
      if(group.some(item=>whole.test(item.label)&&item.value===0)&&group.every(item=>item.value===0))
        evidence[kind] ??= `${heading} · ${group.map(item=>item.label+" "+item.value).join(" · ")}`;
    }
  }
  return evidence;
}

export function peerFundingBalances(tables: ReturnType<typeof peerNoteTables>, face: { loans: number[]; leases: number[] }) {
  const totals = {loans:new Set<number>(),leases:new Set<number>()};
  const register = (loans: number | null, leases: number | null) => {
    if (loans != null) totals.loans.add(loans);
    if (leases != null) totals.leases.add(leases);
  };
  const ending = /^(?:분기말|반기말|기말)(?:잔액|부채)?$/;
  const otherName = /^(?:예수보증금|예수부채|임대보증금|파생상품부채|파생상품|미지급배당금|미지급금|보증금|보증금부채|배당금지급채무|비지배지분부채|기타재무활동부채|재무활동에서생기는기타부채)$/;
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  for (const table of tables) {
    if (!/재무활동에서(?:생기는|발생하는)부채의(?:조정|변동).*(?:당분기|당반기|당기)\(단위:/.test(nameOf(table.context))) continue;
    const scale = unitScale(table.context);
    if (!scale) continue;
    const match = (a: number, b: number) => Math.abs(a - b) <= scale / 2;
    const add = (type: "loans" | "leases", printed: number, limit: number) => {
      const value = sum(face[type]);
      if (face[type].length && Math.abs(value - printed) > limit) return null;
      return face[type].length ? value : printed;
    };
    const opening = table.rows.findIndex(row => /^(?:재무활동에서(?:생기는|발생하는))?기초(?:부채|잔액)?$/.test(n(row[0] ?? "")));
    const endRow = table.rows.findIndex(row => /^(?:재무활동에서(?:생기는|발생하는))?기말부채$/.test(n(row[0] ?? "")) || ending.test(n(row[0] ?? "")));
    if (opening > 0 && endRow > opening + 1) {
      const types = table.rows[opening-1].slice(1).map(n);
      const totalColumn = types.findIndex(type => /^재무활동에서(?:생기는|발생하는)부채합계$|^합계$/.test(type));
      const amounts = table.rows.slice(opening,endRow+1).map(row => row.slice(-types.length).map(cell=>noteAmount(cell) ?? (cell === "" ? 0 : NaN)));
      if (types.some(type=>leaseName.test(type)) && types.every(type=>
        debtName.test(type) || leaseName.test(type) || otherName.test(type) || types[totalColumn] === type) &&
        amounts.every(row=>row.length===types.length && row.every(Number.isFinite))) {
        const closingAmounts=amounts.at(-1)!;
        const components=(pattern:RegExp)=>closingAmounts.filter((_,i)=>pattern.test(types[i]));
        if ((totalColumn<0 || Math.abs(sum(closingAmounts.filter((_,index)=>index!==totalColumn))-closingAmounts[totalColumn]) <=
          (scale===1 ? 0 : types.length/2)) && closingAmounts.every((ending,i)=>ending>=0 && Math.abs(sum(amounts.slice(0,-1).map(row=>row[i]))-ending) <=
          (scale===1 ? 0 : amounts.length/2))) {
          const debt=components(debtName), lease=components(leaseName);
          const hasUnclassified = types.some(type=>/^기타재무활동부채$|^재무활동에서생기는기타부채$/.test(type));
          const loans=hasUnclassified ? null : add("loans",sum(debt)*scale,debt.length*scale/2);
          const leases=add("leases",sum(lease)*scale,lease.length*scale/2);
          register(loans,leases);
        }
      }
    }
    const closing = table.rows.find(row => ending.test(n(row[0] ?? "")));
    if (closing && table.rows.slice(0, 4).flat().some(cell => /^재무활동에서(?:생기는|발생하는)부채합계$/.test(n(cell)))) {
      const parts = closing.slice(1, -1).map(noteAmount).filter((value): value is number => value != null && value !== 0);
      const printed = noteAmount(closing.at(-1));
      const combined = [...face.loans, ...face.leases].filter(Boolean).sort((a, b) => a - b);
      if (printed == null || parts.length !== combined.length || parts.some(value => value < 0) ||
        !parts.sort((a, b) => a - b).every((value, i) => match(value * scale, combined[i])) ||
        Math.abs(sum(parts) - printed) > (scale === 1 ? 0 : (parts.length + 1) / 2)) continue;
      const loans = sum(face.loans), leases = sum(face.leases);
      register(loans,leases);
      continue;
    }
    const heading = table.rows.findIndex(row => ending.test(n(row.at(-1) ?? "")) && row.some(cell => /^기초/.test(n(cell))));
    if (heading < 0) continue;
    const groups: Record<"loans" | "leases" | "other", number[]> = { loans: [], leases: [], other: [] };
    let total: number | null = null;
    let unknown = false;
    for (const row of table.rows.slice(heading + 1)) {
      const end = noteAmount(row.at(-1));
      if (end == null) continue;
      const labels = row.slice(0, -1).map(n);
      const group = labels.some(cell => debtName.test(cell)) ? "loans" : labels.some(cell => leaseName.test(cell)) ? "leases" :
        labels.some(cell => otherName.test(cell)) ? "other" : null;
      if (group) groups[group].push(end);
      else if (labels.some(cell => /^(?:재무활동에서(?:생기는|발생하는)부채|자산부채변동의유동비유동분류|)합계$/.test(cell))) total = end;
      else if (end !== 0) unknown = true;
    }
    const values = Object.values(groups).flat();
    if (unknown || total == null || !values.length || Math.abs(sum(values) - total) > (scale === 1 ? 0 : (values.length + 1) / 2)) continue;
    const resolve = (type: "loans" | "leases") => groups[type].some(value => value < 0) ? null :
      add(type, sum(groups[type]) * scale, scale * groups[type].length / 2);
    const loans = resolve("loans"), leases = resolve("leases");
    register(loans,leases);
  }
  const single = (values:Set<number>) => values.size === 1 ? values.values().next().value ?? null : null;
  const loans=single(totals.loans), leases=single(totals.leases);
  return loans==null&&leases==null ? null : {loans,leases};
}

/** Validate the explicitly reported total of financing liabilities and its ending components. */
export function peerFundingNoteBalances(tables: ReturnType<typeof peerNoteTables>, face: { loans:number[]; leases:number[] }) {
  const found = { loans:new Set<number>(),leases:new Set<number>(),maximum:new Set<number>() };
  const totalName = /^재무활동에서(?:생기는|발생하는)부채합계$/;
  const nonDebt = /^(?:유동|비유동|단기|장기)?(?:예수보증금|임대보증금|보증금|파생상품부채|파생상품|미지급배당금|배당금지급채무|비지배지분부채)$/;
  const sum = (values:number[]) => values.reduce((total,n)=>total+n,0);
  for(const {context,rows:source} of tables){
    const title = nameOf(context.slice(context.lastIndexOf(">")+1));
    const scale = unitScale(context);
    if(!scale||!/^재무활동에서(?:생기는|발생하는)부채의(?:조정|변동).*당(?:분기|반기|기)\(단위:/.test(title))continue;
    const opening=source.findIndex(row=>/^(?:재무활동에서(?:생기는|발생하는))?(?:기초|분기초|반기초)(?:부채|잔액)?$/.test(n(row[0]??"")));
    const closing=source.findIndex(row=>/^(?:재무활동에서(?:생기는|발생하는))?(?:기말|분기말|반기말)(?:부채|잔액)?$/.test(n(row[0]??"")));
    const columns=source[opening-1];
    const rows=columns&&closing>opening+1&&columns.slice(1).some(cell=>totalName.test(n(cell)))&&
      source.slice(opening,closing+1).every(row=>row.length===columns.length) ?
      [["","기초",...source.slice(opening+1,closing).map(row=>row[0]),"기말"],
        ...columns.slice(1).map((cell,i)=>[cell,...source.slice(opening,closing+1).map(row=>row[i+1])])] : source;
    const header=rows.findIndex(row=>/^(?:재무활동에서(?:생기는|발생하는))?(?:기말|분기말|반기말)(?:부채|잔액)?$/.test(n(row.at(-1)??"")) &&
      row.some(cell=>/^(?:재무활동에서(?:생기는|발생하는))?(?:기초|분기초|반기초)(?:부채|잔액)?$/.test(n(cell))));
    if(header<0)continue;
    const first=rows[header].findIndex(cell=>/^(?:재무활동에서(?:생기는|발생하는))?(?:기초|분기초|반기초)(?:부채|잔액)?$/.test(n(cell)));
    const width=rows[header].length-first;
    const positions=rows.slice(header+1).flatMap(row=>{
      const label=n(row.slice(0,-width).filter(Boolean).at(-1)??"");
      if(!label || noteAmount(row.at(-1))==null)return [];
      return [{label,values:row.slice(-width).map(noteAmount)}];
    });
    const totals=positions.filter(row=>totalName.test(row.label));
    const parts=positions.filter(row=>!totalName.test(row.label));
    const numbers=(row:typeof parts[number])=>row.values as number[];
    if(totals.length!==1 || !parts.length || positions.some(row=>row.values.length!==width||
      row.values.some(n=>n==null)||row.values.at(-1)!<0))continue;
    const tolerance=(count:number)=>scale===1?0:(count+1)/2;
    if(positions.some(row=>Math.abs(sum(numbers(row).slice(0,-1))-numbers(row).at(-1)!)>tolerance(width-1)))continue;
    const combined=numbers(totals[0]).at(-1)!;
    if(Math.abs(sum(parts.map(row=>numbers(row).at(-1)!))-combined)>tolerance(parts.length))continue;
    const valuesFor=(pattern:RegExp)=>parts.filter(row=>pattern.test(row.label)).map(row=>numbers(row).at(-1)!*scale);
    const loans=valuesFor(debtName), leases=valuesFor(leaseName);
    if(!loans.length&&!leases.length)continue;
    const covers = (type:"loans"|"leases", parts:number[]) => {
      const reported=face[type].filter(Boolean);
      if(!reported.length)return true;
      const unused=[...parts];
      if(reported.every(value=>{
        const index=unused.findIndex(part=>Math.abs(value-part)<= (scale===1?0:scale/2));
        if(index<0)return false;
        unused.splice(index,1);
        return true;
      }))return true;
      return Math.abs(sum(reported)-sum(parts))<=tolerance(parts.length)*scale;
    };
    if(loans.length&&covers("loans",loans)&&parts.every(row=>debtName.test(row.label)||leaseName.test(row.label)||
      nonDebt.test(row.label)||numbers(row).at(-1)===0)) {
      const reported=sum(face.loans);
      found.loans.add(reported&&Math.abs(reported-sum(loans))<=tolerance(loans.length)*scale?reported:sum(loans));
    }
    if(leases.length&&covers("leases",leases)){
      const reported=sum(face.leases);
      found.leases.add(reported&&Math.abs(reported-sum(leases))<=tolerance(leases.length)*scale?reported:sum(leases));
    }
    // Some financial notes contain an unclassified balance. Its carrying amount
    // still belongs in the upper bound if the full roll-forward covers the face.
    if(covers("loans",loans)&&covers("leases",leases)&&(face.loans.some(Boolean)||face.leases.some(Boolean))){
      const total=combined*scale;
      found.maximum.add(scale===1?total:total+Math.ceil(scale/2));
    }
  }
  const unique=(values:Set<number>)=>values.size===1?values.values().next().value??null:null;
  return {loans:unique(found.loans),leases:unique(found.leases),maximum:unique(found.maximum)};
}

export function peerLeaseBalance(tables: ReturnType<typeof peerNoteTables>, face: number[]) {
  const known = new Set<number>();
  const balance = face.reduce((sum,value) => sum + value,0);
  for (const {context,rows} of tables) {
    if (!/^리스부채(?:의변동내역(?:에대한공시)?|내역|에대한양적정보공시)(?:당분기말|당반기말|당기말|당분기|당반기|당기)\(단위:/.test(nameOf(context.slice(context.lastIndexOf(">")+1)))) continue;
    const scale=unitScale(context);
    const start=rows.findIndex(row=>/^기초리스부채$/.test(n(row[0]??"")));
    const end=rows.findIndex(row=>/^기말리스부채$/.test(n(row[0]??"")));
    if (!scale || start<0 || end<=start+1) continue;
    const closing=noteAmount(rows[end].at(-1));
    const details=rows.slice(start,end).map(row=>noteAmount(row.at(-1)));
    if (closing==null || closing<0 || !details.every((amount):amount is number=>amount!=null) ||
      Math.abs(details.reduce((sum,value)=>sum+value,0)-closing) > (scale===1 ? 0 : (details.length+1)/2)) continue;
    if (face.length && Math.abs(balance-closing*scale)>scale/2) continue;
    known.add(face.length ? balance : closing*scale);
  }
  return known.size===1 ? known.values().next().value ?? null : null;
}

export function peerLiabilityCategories(tables: ReturnType<typeof peerNoteTables>, face: { loans: number[]; leases: number[] }) {
  const found = { loans: new Set<number>(), leases: new Set<number>() };
  const sum = (items: number[]) => items.reduce((total, value) => total + value, 0);
  const totalName = /^(?:금융부채|합계)$/;
  const splitName = /^(?:유동금융부채|비유동금융부채)$/;
  for (const table of tables) {
    if (!/금융부채의범주별공시(?:당분기말|당반기말|당기말)\(단위:/.test(nameOf(table.context))) continue;
    const scale = unitScale(table.context);
    if (!scale) continue;
    const matches = (a: number, b: number, count: number) => Math.abs(a - b) <= (scale === 1 ? 0 : (count + 1) / 2);
    const register = (type: "loans" | "leases", components: number[], completeNonDebt: boolean) => {
      const total = sum(components);
      const balance = sum(face[type]);
      if (face[type].length && !matches(balance / scale, total, Math.max(components.length,face[type].length))) return;
      if (components.length || (type === "loans" && completeNonDebt && !balance)) {
        found[type].add(face[type].length ? balance : total * scale);
      }
    };
    const carrying = table.rows.filter(row => totalName.test(n(row[0] ?? "")) && noteAmount(row.at(-1)) != null);
    const columns = table.columns;
    if (columns) {
      const row = columns.findIndex(cells => totalName.test(n(cells[0] ?? "")) && cells.slice(1).every(cell => noteAmount(cell) != null));
      const width = columns[row]?.length;
      const header = width == null ? undefined : columns.slice(0,row).find(cells => cells.length === width && cells.some(cell => debtName.test(n(cell))) && cells.some(cell => leaseName.test(n(cell))));
      if (header) {
        const parts = header.slice(1).map((category, i) => ({ name: n(category), value: noteAmount(columns[row][i + 1])! }));
        const pieces = parts.flatMap((part, i) => {
          if (parts[i+1]?.name === part.name) return [];
          let first=i;
          while (first>0 && parts[first-1].name===part.name) first--;
          const earlier=parts.slice(first,i).map(item=>item.value);
          return [{...part, proven: !earlier.length || matches(sum(earlier),part.value,earlier.length)}];
        });
        const end = pieces.at(-1);
        if (end && pieces.every(part => part.proven && part.value>=0)) {
          const hasTotal = /합계$/.test(end.name);
          const positions = hasTotal ? pieces.slice(0,-1) : pieces;
          if ((!hasTotal || matches(sum(positions.map(p=>p.value)),end.value,positions.length)) && positions.every(p => p.name)) {
            for (const [type, pattern] of [["loans",debtName],["leases",leaseName]] as const) register(type,positions.filter(p=>pattern.test(p.name)).map(p=>p.value),false);
          }
        }
      }
    }
    if (carrying.length !== 1 || !table.rows.slice(0,4).flat().some(cell => /^금융부채의범주합계$/.test(n(cell)))) continue;
    const total = noteAmount(carrying[0].at(-1))!;
    const entries = table.rows.flatMap(row => {
      const value = noteAmount(row.at(-1));
      if (value == null || row === carrying[0]) return [];
      const labels = row.slice(0,-1).filter(cell => cell && noteAmount(cell) == null);
      const name = n(labels.at(-1) ?? "");
      return name && !/공정가치$/.test(name) ? [{name,value}] : [];
    });
    const leaves = entries.filter(({name})=>!splitName.test(name));
    if (leaves.some(e=>e.value < 0) || !matches(sum(leaves.map(e=>e.value)),total,leaves.length)) continue;
    const pureNonDebt = /^(?:(?:유동|비유동|단기|장기)?(?:매입채무|기타지급채무|미지급금|미지급비용|보증금|임대보증금|예수보증금|파생상품부채)|매입채무및기타채무)$/;
    const completeNonDebt = leaves.every(({name,value})=>!value || leaseName.test(name) || pureNonDebt.test(name));
    for (const [type, pattern] of [["loans",debtName],["leases",leaseName]] as const) register(type,leaves.filter(e=>pattern.test(e.name)).map(e=>e.value),completeNonDebt);
  }
  const unique = (values: Set<number>) => values.size === 1 ? values.values().next().value ?? null : null;
  return { loans: unique(found.loans), leases: unique(found.leases) };
}

export function peerLoansAndBonds(tables: ReturnType<typeof peerNoteTables>, face: number[]) {
  const balance = face.reduce((total, value) => total + value, 0);
  const withBonds = /^차입금\(사채포함\)(?:합계)?$|^차입금(?:및|과)사채(?:합계)?$/;
  const matches = tables.some(table => {
    if (!/(?:차입금내역|차입금의구성|차입금및사채|차입금과사채).*(?:당분기말|당반기말|당기말)\(단위:/.test(nameOf(table.context))) return false;
    const scale = unitScale(table.context);
    return scale != null && table.rows.some(row => {
      const value = noteAmount(row.at(-1));
      return value != null && Math.abs(balance - value * scale) <= scale / 2 &&
        row.slice(0, -1).filter(cell => cell && noteAmount(cell) == null).map(nameOf).some(cell => withBonds.test(cell)) &&
        !row.slice(0, -1).some(cell => /^(?:비?유동|단기|장기)차입금/.test(nameOf(cell)));
    });
  });
  return matches ? balance : null;
}

export function peerSeparateLoanAndBondNotes(tables: ReturnType<typeof peerNoteTables>, face:{loans:number[];bonds:number[]}, annual:boolean) {
  if(!face.loans.some(Boolean)||!face.bonds.some(Boolean))return null;
  const loans=new Set<number>(), bonds=new Set<number>();
  const sum=(values:number[])=>values.reduce((acc,value)=>acc+value,0);
  for(const {rows,context} of tables){
    const title=nameOf(context.slice(context.lastIndexOf(">")+1));
    if(!(annual?/당기(?:말)?\(단위:/:/당(?:분기|반기)말\(단위:/).test(title))continue;
    const scale=unitScale(context);
    if(!scale)continue;
    const fallsWithin=(a:number,b:number,count:number)=>Math.abs(a-b)<=(scale===1?0:scale*(count+1)/2);
    if(/^사채의(?:구성내역|내역)/.test(title)){
      const header=rows.findIndex(row=>/^장부금액합계$/.test(n(row.at(-1)??""))&&row.some(cell=>/^총장부금액$/.test(n(cell))));
      if(header<0)continue;
      const parts=rows.slice(header+1).filter(row=>row.slice(0,-1).some(cell=>/^(?:유동성|비유동|유동|단기|장기|전환|교환|신주인수권부|일반)*사채$/.test(n(cell))));
      if(!parts.length||rows.slice(header+1).some(row=>!parts.includes(row)&&noteAmount(row.at(-1))!=null&&
        !/^(?:사채)?합계$/.test(n(row[0]??""))))continue;
      const amounts=parts.map(row=>row.slice(-rows[header].length+1).map(noteAmount));
      if(amounts.some(row=>row.some(n=>n==null)||row.at(-1)!<0 ||
        !fallsWithin(sum(row.slice(0,-1) as number[])*scale,row.at(-1)!*scale,row.length-1)))continue;
      const total=sum(amounts.map(row=>row.at(-1)!))*scale;
      if(fallsWithin(total,sum(face.bonds),amounts.length))bonds.add(sum(face.bonds));
    }else if(/^차입금의(?:구성내역|내역)/.test(title)){
      const parts=rows.flatMap(row=>{
        const kind=n(row[0]??"");
        const value=noteAmount(row[1]);
        return row.length===2 && value!=null && value>=0 ? [{kind,value:value*scale}] : [];
      });
      if(parts.length!==4)continue;
      const [short,current,subtotal,long]=parts;
      if(!/^단기차입금$/.test(short.kind)||!/^유동성장기차입금$/.test(current.kind)||
        !/^유동성?합계$/.test(subtotal.kind)||!/^장기차입금$/.test(long.kind)||
        !fallsWithin(short.value+current.value,subtotal.value,2))continue;
      const known=face.loans.filter(Boolean);
      if (known.length<2||!known.every(value=>[short,current,long].some(item=>fallsWithin(value,item.value,1))))continue;
      loans.add(subtotal.value+long.value);
    }
  }
  return loans.size===1&&bonds.size===1 ? loans.values().next().value!+bonds.values().next().value! : null;
}

/** Use aggregate carrying-amount tags and ignore instrument, fair-value and maturity dimensions. */
export function peerTaggedDebtNotes(xml:string, scope:Scope, year:number, quarter:number, face:{loans:number[];leases:number[]}) {
  const notes=peerNoteSection(xml,scope);
  const period=quarter===4?"FY":quarter===3?"TQA":quarter===2?"HY":"FQ";
  const base=`CFY${year}e${period}_ifrs-full_ConsolidatedAndSeparateFinancialStatementsAxis_ifrs-full_${scope==="CFS"?"Consolidated":"Separate"}Member`;
  const carrying="_ifrs-full_CarryingAmountAccumulatedDepreciationAmortisationAndImpairmentAndGrossCarryingAmountAxis_dart_ReportedAmountMember";
  const values={loan:[] as {won:number;scale:number}[],lease:[] as {won:number;scale:number}[],
    current:[] as {won:number;scale:number}[],noncurrent:[] as {won:number;scale:number}[]};
  for(const row of notes.matchAll(/<TR\b[^>]*>([\s\S]*?)<\/TR>/gi)){
    if(!/(?:Borrowings|LeaseLiabilities)"/.test(row[1]))continue;
    const labels=[...row[1].matchAll(/<(TH|TD|TE)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(cell=>n(clean(cell[2])));
    const kindByCode:Record<string,keyof typeof values>={LeaseLiabilities:"lease",CurrentLeaseLiabilities:"current",
      NoncurrentLeaseLiabilities:"noncurrent",Borrowings:"loan"};
    for(const cell of row[1].matchAll(/<TE\b([^>]*)>([^<>]+)<\/TE>/gi)){
      const code=cell[1].match(/\bACODE="ifrs-full_(\w+)"/)?.[1]??"";
      const kind=kindByCode[code];
      if(!kind)continue;
      const context=cell[1].match(/\bACONTEXT="([^"]+)"/)?.[1];
      if(context!==base&&context!==base+carrying)continue;
      if(kind==="loan"&&!labels.some(item=>allBorrowings.test(item)))continue;
      if(kind==="lease"&&!labels.some(item=>/^리스부채$|^리스부채의장부금액$|^리스부채합계$/.test(item)))continue;
      const decimal=cell[1].match(/\bADECIMAL="(0|-3|-6)"/)?.[1];
      const reported=amount(clean(cell[2]));
      if(decimal==null||reported==null||reported<0)continue;
      const scale=10**-Number(decimal);
      values[kind].push({won:reported*scale,scale});
    }
  }
  const sum=(values:number[])=>values.reduce((acc,value)=>acc+value,0);
  function consistent(candidates:{won:number;scale:number}[], balances:number[]){
    const exact=[...candidates].sort((a,b)=>a.scale-b.scale)[0];
    if(!exact || candidates.some(item=>Math.abs(item.won-exact.won)>(item.scale===1&&exact.scale===1?0:(item.scale+exact.scale)/2)))return null;
    const total=sum(balances);
    if(total>exact.won+(exact.scale===1?0:exact.scale/2))return null;
    return total>0&&Math.abs(total-exact.won)<=(exact.scale===1?0:exact.scale/2)?total:exact.won;
  }
  const current=consistent(values.current,[]),noncurrent=consistent(values.noncurrent,[]);
  const lease=consistent(values.lease,face.leases);
  const classified=current!=null&&noncurrent!=null ? current+noncurrent : null;
  const joined=classified!=null&&classified>=sum(face.leases)?classified:null;
  const borrowing=consistent(values.loan,face.loans);
  return {loans:borrowing===sum(face.loans)?borrowing:null,leases:lease??joined};
}

type FundingStatementLine = { label:string; id:string; won:number };

/** Reconcile the carrying column across statement and note layouts with maturity subtotals. */
export function peerReconciledDebtAmounts(tables:ReturnType<typeof peerNoteTables>, statement:FundingStatementLine[]) {
  const loanLabel=/^(?:(?:(?:비유동성?|유동성?|장단기|단기|장기|원화|외화|금융기관))*차입(?:금|부채)(?:\((?:사채(?:포함|제외)|원화|외화)\))?(?:의(?:비)?유동성(?:대체)?부분)?|(?:유동성?|비유동성?|장기|단기)?(?:(?:차입금(?:및|과)(?:장기)?사채)|(?:사채(?:및|과)(?:장기)?차입금))|(?:유동성?|비유동성?|단기|장기|일반|전환|교환|신주인수권부|전자단기)*사채|기업어음)$/;
  const combined=(prefix:string)=>new RegExp(`^${prefix}(?:차입금(?:및|과)사채|사채(?:및|과)차입금|차입금\\(사채포함\\))$`);
  const fullCurrent=combined("(?:단기|유동성?)");
  const fullNoncurrent=combined("(?:장기|비유동성?)");
  const leaseLabel=/^(?:유동|비유동|유동성|금융|단기|장기)?리스(?:부채|채무)$/;
  const nonDebt=/^(?:(?:유동|비유동|단기|장기|기타|장단기))*?(?:매입채무(?:및기타(?:유동|비유동)?채무)?|매입채무와기타채무|미지급금(?:및기타채무)?|미지급비용|예수금|보증금|임대보증금|금융보증부채|파생상품부채|파생금융부채|기타채무|미지급배당금|기타지급채무)$/;
  const debtRows=statement.filter(row=>loanLabel.test(n(row.label))||
    /^(?:Current|Noncurrent)?(?:PortionOf)?(?:Noncurrent)?(?:Shortterm|Longterm)?(?:LoansReceived|Borrowings|BondsIssued)\w*$/i.test(row.id));
  const leaseRows=statement.filter(row=>leaseLabel.test(n(row.label))||/^(?:Current|Noncurrent)LeaseLiabilities$/.test(row.id));
  const sum=(values:number[])=>values.reduce((total,next)=>total+next,0);
  const result={loans:new Set<number>(),leases:new Set<number>()};
  const currentTotal=debtRows.filter(r=>fullCurrent.test(n(r.label)));
  const noncurrentTotal=debtRows.filter(r=>fullNoncurrent.test(n(r.label)));
  const known={loans:sum(debtRows.map(row=>row.won)),leases:sum(leaseRows.map(row=>row.won))};
  for (const {context,rows} of tables) {
    const title=nameOf(context.slice(context.lastIndexOf(">")+1));
    const headerText=rows.slice(0,4).flat().filter(x=>x.length<90).join(" ");
    const scale=unitScale(title)??unitScale(headerText);
    if(!scale||(/^전(?:분기|기|반기)말\(단위:/.test(title)))continue;
    const currentTitle=/당(?:분기|반기)말\(단위:/.test(title);
    const currentTable=/당\s*(?:분기|반기)\s*말/.test(headerText);
    if(/리스부채/.test(title)&&!/(?:전분기말만|특수관계자|만기분석|현금유출|비용의내역)/.test(title)){
      const periodRow=rows.find(row=>row.some(cell=>/^당(?:분기|반기)말$/.test(n(cell)))&&row.some(cell=>/^전(?:기|분기|반기)말$/.test(n(cell))));
      const position=periodRow?.findIndex(cell=>/^당(?:분기|반기)말$/.test(n(cell)))??-1;
      if(position>=0&&/(?:리스부채금액|리스부채의내역|리스부채의유동및비유동구분|리스부채장부금액)/.test(title)){
        const offset=periodRow!.length-position;
        const pair=rows.flatMap(row=>{
          const label=n(row[0]??"");
          const amount=noteAmount(row[row.length-offset]);
          return amount==null||amount<0?[]:[{label,amount}];
        });
        const current=pair.filter(row=>/^유동성?리스부채$/.test(row.label));
        const noncurrent=pair.filter(row=>/^비유동리스부채$/.test(row.label));
        if(current.length===1&&noncurrent.length===1){
          const value=(current[0].amount+noncurrent[0].amount)*scale;
          const recorded=known.leases;
          if(recorded<=value+(scale===1?0:scale))result.leases.add(recorded&&Math.abs(recorded-value)<=(scale===1?0:scale)?recorded:value);
        }
      }
      if(/당분기.{0,65}리스부채의변동내역/.test(title)||/리스부채의변동내역.*\(단위:[^)]+\)(?:1\)|①)?당분기$/.test(title)){
        const headings=rows.find(row=>row.some(cell=>/^기초(?:금액)?$/.test(n(cell)))&&
          /^(?:당분기말|기말|합계)$/.test(n(row.at(-1)??"")));
        const current=rows.find(row=>/^리스부채$/.test(n(row[0]??"")));
        if(headings&&current&&headings.length===current.length){
          const money=current.slice(1).map(noteAmount);
          if(money.length>=4&&money.every((value):value is number=>value!=null)){
            const closing=money.at(-1)!;
            const value=closing*scale;
            if(closing>=0&&Math.abs(sum(money.slice(0,-1))-closing)<=(scale===1?0:money.length/2)&&
              known.leases<=value+(scale===1?0:scale/2))result.leases.add(known.leases&&Math.abs(known.leases-value)<=(scale===1?0:scale/2)?known.leases:value);
          }
        }
      }
    }
    if(!currentTitle&&!currentTable)continue;
    const names=/(?:차입금|금융부채|리스부채|자본(?:으로관리|구조|위험|관리)|부채의공정가치측정|범주별금융상품)/.test(title+nameOf(headerText));
    if(!names||/만기분석|채권자별만기|특수관계자|담보|약정|공정가치측정에사용/.test(title))continue;
    const fits=(won:number,shown:number,count=1)=>Math.abs(won-shown*scale)<=(scale===1?0:scale*count/2);
    if(currentTotal.length===1&&noncurrentTotal.length===1&&debtRows.filter(row=>row.won>0).length===2){
      const [a]=currentTotal,[b]=noncurrentTotal;
      const printed=rows.filter(row=>row.length<=8).flat().map(noteAmount).filter((v):v is number=>v!=null);
      if(printed.some((value,i)=>fits(a.won,Math.abs(value))&&printed.some((other,j)=>i!==j&&fits(b.won,Math.abs(other)))))
        result.loans.add(a.won+b.won);
    }
    const bookHeader=rows.slice(0,5).find(row=>row.some(cell=>/^(?:순)?장부금액(?:합계)?$/.test(n(cell))));
    const periodHeader=rows.slice(0,4).find(row=>row.some(cell=>/^당(?:분기|반기)말$/.test(n(cell)))&&
      row.some(cell=>/^전(?:분기|반기|기)말$/.test(n(cell))));
    const loanDetail=/(?:차입금(?:의)?(?:구성내역|장부금액|내역|에대한세부정보)|(?:연결실체의)?차입금구성내역|사채및차입금의내역|차입금과사채에대한세부정보|실행차입금내역)/.test(title);
    const capital=/(?:자본(?:으로관리|관리|위험|조달비율)|순차입금비율)/.test(title);
    let fromEnd:number|null=null;
    if(currentTitle&&bookHeader){
      const pos=bookHeader.findIndex(cell=>/^(?:순)?장부금액(?:합계)?$/.test(n(cell)));
      if(bookHeader.filter(cell=>/^(?:순)?장부금액(?:합계)?$/.test(n(cell))).length===1)fromEnd=bookHeader.length-pos;
    }else if(currentTable&&periodHeader&&bookHeader){
      const columns=bookHeader.map(n);
      if(columns.filter(cell=>/^장부금액$/.test(cell)).length===2&&
        periodHeader.filter(cell=>/^당(?:분기|반기)말$/.test(n(cell))).length===1&&
        periodHeader.findIndex(cell=>/^당/.test(n(cell)))<periodHeader.findIndex(cell=>/^전/.test(n(cell))))
        fromEnd=columns.length-columns.findIndex(cell=>/^장부금액$/.test(cell));
    }
    if(fromEnd==null&&currentTable&&periodHeader&&!bookHeader&&(loanDetail||capital)){
      const pos=periodHeader.findIndex(cell=>/^당(?:분기|반기)말$/.test(n(cell)));
      if(pos>=0&&pos<periodHeader.findIndex(cell=>/^전/.test(n(cell))))fromEnd=periodHeader.length-pos;
    }
    if(fromEnd==null&&currentTitle&&rows.slice(0,5).flat().some(cell=>/^금융부채의(?:범주|종류)합계$/.test(n(cell))))fromEnd=1;
    if(fromEnd==null&&currentTitle&&(capital||loanDetail||/^비파생금융부채의장부금액/.test(title))&&
      rows.slice(0,3).some(row=>row.some(cell=>/^(?:공시금액|자본위험|총장부금액|이자율유형합계)$/.test(n(cell)))))fromEnd=1;
    if(fromEnd==null){
      if(currentTitle&&/^금융부채의공시/.test(title)&&rows.length<=4){
        const horizontal=rows[0]?.slice(1).map(n);
        const carrying=rows.find(row=>/^금융부채$/.test(n(row[0]??"")));
        if(horizontal?.length===2&&horizontal.includes("사채")&&horizontal.includes("차입금")&&carrying?.length===3){
          const amounts=carrying.slice(1).map(noteAmount);
          if(known.loans>0&&amounts.every((item):item is number=>item!=null&&item>=0)&&fits(known.loans,sum(amounts),2))
            result.loans.add(known.loans);
        }
      }
      continue;
    }
    const parts=rows.slice(1).flatMap(row=>{
      const position=row.length-fromEnd!;
      const label=n(row.slice(0,position).filter(cell=>cell&&noteAmount(cell)==null).at(-1)??"");
      const value=noteAmount(row[position]);
      return value==null||!label?[]:[{label,value}];
    });
    if(parts.some(row=>row.value<0)&&parts.some(row=>row.value>0))continue;
    for(const row of parts)row.value=Math.abs(row.value);
    const declaredLoan=parts.filter(row=>allBorrowings.test(row.label.replace(/\([A-Z]\)$/,""))||
      ((loanDetail||capital)&&/^(?:총차입금|차입금총계)$/.test(row.label)));
    if(known.loans>0&&declaredLoan.length===1&&fits(known.loans,declaredLoan[0].value,1)&&
      !rows.some(row=>/(?:총차입금|차입금총계).{0,35}리스부채.{0,8}포함/.test(n(row.join(" ")))))result.loans.add(known.loans);
    const declaredLease=parts.filter(row=>/^리스부채합계$|^리스부채의장부금액$/.test(row.label));
    if(known.leases>0&&declaredLease.length===1&&fits(known.leases,declaredLease[0].value,1))result.leases.add(known.leases);
    const subtotal=(label:string)=>/^(?:유동성?|비유동성?)(?:부채|금융부채|소계|합계)$/.test(label);
    const total=(label:string)=>/^(?:(?:장부금액|금융부채|차입금|차입부채|차입금및사채)(?:의)?)?(?:합계|총계)$/.test(label);
    const totals=parts.filter(row=>total(row.label));
    if(loanDetail&&known.loans>0){
      const covered=totals.length===1?totals[0]:parts.length===1&&/^실행차입금내역/.test(title)&&parts[0].label==="차입금"?parts[0]:undefined;
      if(covered&&fits(known.loans,covered.value)&&
        !/^(?:단기|장기|유동|비유동)차입금/.test(title)&&
        !parts.some(row=>/리스부채|금융리스|할인되지않은|기타금융부채/.test(row.label)&&row.value>0))result.loans.add(known.loans);
    }
    if(totals.length!==1)continue;
    const leaves=parts.filter(row=>!subtotal(row.label)&&!total(row.label));
    const sumLeaves=sum(leaves.map(row=>row.value));
    if(!leaves.length||!fits(sumLeaves*scale,totals[0].value,leaves.length+1))continue;
    const loan=leaves.filter(row=>loanLabel.test(row.label));
    const lease=leaves.filter(row=>leaseLabel.test(row.label));
    for(const [type, items] of [["loans",loan],["leases",lease]] as const){
      if(!items.length)continue;
      const printed=sum(items.map(row=>row.value));
      if(known[type]>0&&fits(known[type],printed,items.length+1)&&
        (type==="leases"||leaves.every(row=>row.value===0||loanLabel.test(row.label)||leaseLabel.test(row.label)||nonDebt.test(row.label))||
          (loan.some(row=>/사채/.test(row.label))&&leaves.every(row=>loanLabel.test(row.label))))) result[type].add(known[type]);
    }
  }
  const unique=(candidates:Set<number>)=>candidates.size===1?candidates.values().next().value??null:null;
  return {loans:unique(result.loans),leases:unique(result.leases)};
}

/** Read carrying balances from current-period notes whose displayed components reconcile. */
export function peerDebtCarryingBalances(tables: ReturnType<typeof peerNoteTables>, face: { loans: number[]; leases: number[] }, annual=false) {
  const balances = { loans: [] as { value: number; tolerance: number }[], leases: [] as { value: number; tolerance: number }[] };
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const term = /^(?:유동|비유동|유동성)?(?:장기|단기)?리스부채$/;
  const other = /^(?:(?:유동|비유동|단기|장기)?(?:매입채무|매입채무및기타채무|기타채무|기타지급채무|미지급금|미지급비용|보증금|임대보증금|예수보증금|파생상품금융부채|파생금융부채|파생상품부채|예수금|계약부채|선수금|선수수익))$/;
  for (const { rows, context } of tables) {
    const heading = nameOf(context.slice(context.lastIndexOf(">") + 1));
    if (!(annual?/당기(?:말)?\(단위:/:/당(?:분기|반기)말\(단위:/).test(heading)) continue;
    const scale = unitScale(context);
    if (!scale) continue;
    const debtNote = /^(?:차입금(?:에대한세부정보|의(?:구성내역|내역)|의?구성|의?내역)|차입금및사채의?(?:내역|구성))/.test(heading);
    const leaseNote = /^리스부채의유동및비유동구분/.test(heading);
    const category = /^(?:범주별금융부채|금융부채의범주별공시|금융부채의장부금액과공정가치|금융부채의공시)/.test(heading);
    const capital = /^자본(?:관리|위험관리|조달비율)/.test(heading);
    if (!debtNote && !leaseNote && !category && !capital) continue;
    if (rows.slice(0, 4).flat().some(cell => /만기합계|할인되지않은/.test(n(cell)))) continue;
    const lines = rows.flatMap(row => {
      const label = n(row.slice(0,-1).filter(cell=>cell&&noteAmount(cell)==null).at(-1) ?? "");
      const value = noteAmount(row.at(-1));
      return value == null || value < 0 || !label ? [] : [{ label, value }];
    });
    const tolerance = (count: number) => scale === 1 ? 0 : scale * (count + 1) / 2;
    const add = (type: "loans"|"leases", value: number, components: number[]) => {
      const won = value * scale;
      const identified = sum(face[type]);
      if (identified > won + tolerance(components.length)) return;
      balances[type].push({value: Math.abs(won - identified) <= tolerance(components.length) && face[type].length ? identified : won,
        tolerance: tolerance(components.length)});
    };
    if (capital) {
      const explicit = lines.filter(line => allBorrowings.test(line.label.replace(/\([A-Z]\)$/,"")));
      const leaseIncluded = rows.some(row => /(?:총차입금|차입금\(사채포함\)).{0,35}리스부채.{0,8}포함/.test(nameOf(row.join(" "))));
      const assetsOrEquity = lines.some(line => /^(?:자본|자본총계|현금및현금성자산|현금및예치금)(?:\([A-Z]\))?$/.test(line.label));
      if (explicit.length === 1 && !leaseIncluded && assetsOrEquity) add("loans",explicit[0].value,[explicit[0].value]);
    } else if (debtNote) {
      const explicit = lines.filter(line => allBorrowings.test(line.label));
      const parts = lines.filter(line => debtName.test(line.label) && !allBorrowings.test(line.label));
      const total = explicit.length === 1 ? explicit[0] : lines.find(line => /^(?:차입금|장부금액)?(?:총계|합계)$/.test(line.label));
      if (explicit.length===1 && explicit[0].value>0 && face.loans.some(Boolean) &&
        Math.abs(sum(face.loans)-explicit[0].value*scale)<=tolerance(face.loans.length)) {
        add("loans",explicit[0].value,face.loans);
        continue;
      }
      if (!total || !parts.length || Math.abs(sum(parts.map(line => line.value)) - total.value) * scale > tolerance(parts.length)) continue;
      // A loans-only disclosure cannot establish that the issuer has no bonds.
      if (!explicit.length && !parts.some(line => /사채/.test(line.label)) &&
        (!face.loans.length || Math.abs(sum(face.loans) - total.value * scale) > tolerance(parts.length))) continue;
      add("loans", total.value, parts.map(line => line.value));
    } else if (leaseNote) {
      const current = lines.filter(line => /^유동리스부채$/.test(line.label));
      const noncurrent = lines.filter(line => /^비유동리스부채$/.test(line.label));
      const total = lines.filter(line => /^(?:리스부채)?합계$/.test(line.label));
      if (current.length === 1 && noncurrent.length === 1 && total.length === 1 &&
        Math.abs(current[0].value + noncurrent[0].value - total[0].value) * scale <= tolerance(2))
        add("leases",total[0].value,[current[0].value,noncurrent[0].value]);
    } else {
      const matrix = rows[0];
      const byKind = matrix?.length >= 3 && /^(?:금융부채의종류|금융부채의범주|금융부채|)합계$/.test(n(matrix.at(-1)??"")) &&
        rows.slice(1).find(row => row.length===matrix.length&&/^금융부채(?:장부금액)?$/.test(n(row[0]??"")));
      if (byKind) {
        const parts = matrix.slice(1,-1).map((label,i)=>({label:n(label),value:noteAmount(byKind[i+1])}));
        const total = noteAmount(byKind.at(-1));
        if (total!=null && parts.every(part=>part.label&&part.value!=null&&part.value>=0) &&
          Math.abs(sum(parts.map(part=>part.value!))-total)*scale<=tolerance(parts.length)) {
          const lease = parts.filter(part=>term.test(part.label));
          const loan = parts.filter(part=>debtName.test(part.label));
          if(lease.length && lease.every(part=>/^리스부채$/.test(part.label)) && lease.length===1)
            add("leases",lease[0].value!,[lease[0].value!]);
          if(loan.length && parts.every(part=>part.value===0||term.test(part.label)||debtName.test(part.label)||other.test(part.label)))
            add("loans",sum(loan.map(part=>part.value!)),loan.map(part=>part.value!));
        }
      }
      const carryingColumn = matrix?.findIndex(cell => /^상각후원가(?:로)?측정(?:하는)?금융부채(?:범주)?$/.test(n(cell))) ?? -1;
      const otherColumn = matrix?.findIndex(cell => /^(?:당기손익)?공정가치(?:로)?측정(?:하는)?금융부채$/.test(n(cell))) ?? -1;
      if (matrix?.length===3 && carryingColumn>0 && otherColumn>0 && rows.slice(1).every(row=>row.length===3)) {
        const totals = rows.slice(1).filter(row=>/^(?:금융부채)?(?:합계|총계)$/.test(n(row[0])));
        const pieces = rows.slice(1).filter(row=>!totals.includes(row)).map(row=>({label:n(row[0]),
          carrying:row[carryingColumn]==="" ? 0 : noteAmount(row[carryingColumn]),
          fair:row[otherColumn]==="" ? 0 : noteAmount(row[otherColumn])}));
        if (totals.length===1 && pieces.length && pieces.every(row=>row.label&&row.carrying!=null&&row.carrying>=0&&row.fair!=null&&row.fair>=0) &&
          ([["carrying",carryingColumn],["fair",otherColumn]] as const).every(([column,index])=>{
            const total=noteAmount(totals[0][index]);
            return total!=null&&Math.abs(sum(pieces.map(row=>row[column]!))-total)*scale<=tolerance(pieces.length);
          })) {
          const leases=pieces.filter(row=>term.test(row.label));
          const loans=pieces.filter(row=>debtName.test(row.label));
          if (leases.length && leases.every(row=>row.fair===0)) add("leases",sum(leases.map(row=>row.carrying!)),leases.map(row=>row.carrying!));
          if (pieces.every(row=>!row.carrying&&!row.fair||term.test(row.label)||debtName.test(row.label)||other.test(row.label))) {
            const amounts=loans.map(row=>row.carrying!+row.fair!);
            add("loans",sum(amounts),amounts);
          }
        }
      }
      if (!rows.slice(0,5).flat().some(cell => /^(?:금융부채의범주합계|장부금액합계)$/.test(n(cell)))) continue;
      const end = lines.filter(line => /^(?:금융부채)?(?:합계|총계)$|^금융부채$/.test(line.label));
      const pieces = lines.filter(line => !end.includes(line));
      if (end.length !== 1 || !pieces.length || Math.abs(sum(pieces.map(line => line.value))-end[0].value)*scale > tolerance(pieces.length)) continue;
      for (const [type, pattern] of [["loans",debtName],["leases",term]] as const) {
        const parts = pieces.filter(line=>pattern.test(line.label));
        if ((type==="loans"||parts.length>0) && pieces.every(line=>line.value===0||debtName.test(line.label)||term.test(line.label)||other.test(line.label)))
          add(type,sum(parts.map(line=>line.value)),parts.map(line=>line.value));
      }
    }
  }
  function agreed(type: "loans"|"leases") {
    const candidates = balances[type].sort((a,b)=>a.tolerance-b.tolerance);
    const first = candidates[0];
    return first && candidates.every(item=>Math.abs(item.value-first.value) <= item.tolerance + first.tolerance) ? first.value : null;
  }
  return {loans:agreed("loans"),leases:agreed("leases")};
}

function readOriginal(xml: string, scope: Scope, end: string) {
  const titles = Array.from(xml.matchAll(/<TITLE\b[^>]*>([^<]+)<\/TITLE>/g));
  const prefix = scope === "CFS" ? "연결" : "";
  const statements = {} as Statements;
  for (const [id, title] of [["BS", "재무상태표"], ["CF", "현금흐름표"], ["IS", "(?:포괄)?손익계산서"]] as const) {
    const pattern = new RegExp(`^\\d+-\\d+\\.\\s*${prefix}\\s*${title}$`);
    const i = titles.findIndex(t => pattern.test(t[1].trim()));
    statements[id] = i < 0 ? [] : rows(xml.slice(titles[i].index, titles[i + 1]?.index));
  }
  if (Object.values(statements).some(table => !table.slice(0, 6).flat().some(cell => cell.includes(end.replaceAll("-", "."))) ||
    !table.slice(0, 6).flat().some(cell => /^\(단위\s*:\s*원\)$/.test(cell)))) {
    throw new Error(`${end} ${scope} DART 원문의 재무기간·단위 확인 실패`);
  }
  const noteStart = titles.find(t => t[1].trim().replace(/\s/g, "") === (scope === "CFS" ? "3.연결재무제표주석" : "5.재무제표주석"));
  const noteEnd = titles.find(t => noteStart && t.index! > noteStart.index! &&
    (scope === "CFS" ? /^4\.\s*재무제표$/.test(t[1].trim()) : /^6\.\s*배당에 관한 사항/.test(t[1].trim())));
  const notes = noteStart && noteEnd ? xml.slice(noteStart.index, noteEnd.index) : "";
  const tables = Array.from(notes.matchAll(/<TABLE\b[^>]*>[\s\S]*?<\/TABLE>/gi), table => ({
    rows: rows(table[0]), context: clean(notes.slice(Math.max(0, table.index! - 350), table.index)).slice(-120),
  }));
  return { statements, tables, verifiedZeroDividend: reportsZeroCashDividends(xml) };
}

const baseFlows: Partial<Record<FlowKey, Metric>> = {
  cfo: "ocf", ppe: "ppe", intangible: "intangible", profit: "profit", operatingProfit: "operatingProfit",
  dividends: "dividends", buybacks: "buybacks", investing: "icf", financing: "financing", fx: "fx",
};
const required = ["cfo", "profit", "operatingProfit", "investing", "financing"] satisfies FlowKey[];
const idOf = (value: string) => value.replace(/^(ifrs-full|ifrs|dart)_/, "");
const supplemental: Partial<Record<FlowKey, RegExp>> = {
  ownerProfit: /^ProfitLossAttributableToOwnersOfParent$/,
  pretaxProfit: /^ProfitLossBeforeTax$/,
  interestPaid: /^InterestPaidClassifiedAs(?:Operating|Financing)Activities$/,
  taxPaid: /^IncomeTaxesPaidRefundClassifiedAsOperatingActivities$/,
  financialPurchases: /^PurchaseOfFinancialAssets(?:Measured)?AtAmortisedCostClassifiedAsInvestingActivities$/,
  financialDisposals: /^ProceedsFromSales(?:OrMaturity)?OfFinancialAssets(?:Measured)?AtAmortisedCostClassifiedAsInvestingActivities$/,
  acquisitions: /^CashFlows(?:UsedInObtaining|FromLosing)ControlOfSubsidiariesOrOtherBusinessesClassifiedAsInvestingActivities$/,
  leasePaid: /^PaymentsOf(?:FinanceLease|Lease)LiabilitiesClassifiedAsFinancingActivities$/,
};

function reportedAdjustments(tables: ReturnType<typeof readOriginal>["tables"], profit: number | null, generated: number | null): CashAdjustments | null {
  if (profit == null || generated == null) return null;
  const candidates = tables.filter(t => /단위\s*:\s*천원/.test(t.context) &&
    t.rows.some(([label]) => /감가상각비/.test(label ?? "")) &&
    t.rows.some(([label, value]) => /순이익|순손실/.test(label ?? "") && Math.abs((amount(value) ?? Infinity) * 1000 - profit) <= 500) &&
    t.rows.some(([label, value]) => /^영업(?:에서|으로부터)창출된현금흐름$/.test(nameOf(label ?? "")) &&
      Math.abs((amount(value) ?? Infinity) * 1000 - generated) <= 500));
  if (candidates.length !== 1) return null;
  const table = candidates[0].rows;
  const start = table.findIndex(([label]) => /순이익|순손실/.test(label ?? ""));
  const end = table.findIndex(([label]) => /^영업(?:에서|으로부터)창출된현금흐름$/.test(nameOf(label ?? "")));
  const entries = table.slice(start + 1, end).map(([label, raw]) => ({ label, n: amount(raw) }));
  if (end <= start || entries.some(r => r.n == null)) return null;
  const changeStart = entries.findIndex(r => /^매출채권의(?:감소|증가)/.test(nameOf(r.label)));
  if (changeStart < 0) return null;
  const lines = entries.map(r => ({ label: r.label, won: r.n! * 1000 }));
  const sum = (list: typeof lines) => list.reduce((total, row) => total + row.won, 0);
  if (Math.abs(profit + sum(lines) - generated) > (lines.length + 2) * 500) return null;
  const pre = lines.slice(0, changeStart);
  const depreciation = sum(pre.filter(r => /감가상각|무형자산상각/.test(r.label)));
  const other = sum(pre.filter(r => !/감가상각|무형자산상각|법인세|이자수익|이자비용|배당수익/.test(r.label)));
  const workingCapital = sum(lines.slice(changeStart).filter(r => /증가|감소|퇴직금.*지급/.test(r.label)));
  return { depreciation, other, workingCapital, rows: lines };
}

export function normalizeDartReport(raw: ApiAccount[], xml: string, year: number, quarter: ValueReport["quarter"], scope: Scope, now: Date): ValueReport {
  const base = parseFinancialReport(raw, { corpCode: shiftUp.corpCode, year, quarter, scope, now });
  const { statements, tables, verifiedZeroDividend } = readOriginal(xml, scope, base.periodEnd);
  const audit: AuditLine[] = [];
  function fromOriginal(statement: Statement, label: string, column: number) {
    const found = statements[statement].filter(r => nameOf(r[0] ?? "") === nameOf(label))
      .map(r => amount(r[column])).filter((n): n is number => n != null);
    return [...new Set(found)];
  }
  function audited(account: ApiAccount | undefined, prior: boolean): number | null {
    if (!account) return null;
    const statement = account.sj_div === "CIS" ? "IS" : account.sj_div as Statement;
    if (prior && statement === "BS") return null;
    const interimIncome = statement === "IS" && quarter !== 4;
    const column = interimIncome ? (prior ? 4 : 2) : (prior ? 2 : 1);
    const api = amount(prior ? (interimIncome ? account.frmtrm_add_amount : account.frmtrm_amount) :
      (interimIncome ? account.thstrm_add_amount : account.thstrm_amount));
    if (api == null) return null;
    const matched = fromOriginal(statement, account.account_nm, column);
    const original = matched.find(n => n === api) ?? (statement === "CF" ? matched.find(n => n === -api) : undefined);
    if (original === undefined) return null;
    if (!prior) audit.push({ statement, label: account.account_nm, api, original });
    return original;
  }
  function baseAccount(metric: Metric) {
    const evidence = base.evidence[metric]?.[0];
    return evidence && raw.find(a => a.account_id === evidence.id && a.account_nm === evidence.name && a.sj_div === evidence.statement);
  }
  function account(pattern: RegExp, ...statement: string[]) {
    const matched = raw.filter(a => statement.includes(a.sj_div) && pattern.test(idOf(a.account_id)));
    return matched.length === 1 ? matched[0] : undefined;
  }
  const allCf = statements.CF.map(row => nameOf(row[0] ?? ""));
  const op = allCf.findIndex(label => /^영업활동.*현금흐름$/.test(label));
  const endOp = allCf.findIndex((label, i) => i > op && /^(투자|재무)활동.*현금흐름$/.test(label));
  function operatingReceipt(kind: "Interest" | "Dividends", prior: boolean) {
    const operating = account(new RegExp(`^${kind}ReceivedClassifiedAsOperatingActivities$`), "CF");
    const alternatives = account(new RegExp(`^${kind}ReceivedClassifiedAs(?:Investing|Financing)Activities$`), "CF");
    if (operating && op >= 0 && endOp > op && allCf.slice(op + 1, endOp).includes(nameOf(operating.account_nm))) return audited(operating, prior);
    if (alternatives && audited(alternatives, prior) != null) return 0;
    return null;
  }
  function flow(prior: boolean): StatementFlow | null {
    const get = (metric: Metric) => audited(baseAccount(metric), prior);
    const getSupplemental = (key: FlowKey) => {
      const pattern = supplemental[key];
      if (!pattern) return null;
      return audited(account(pattern, ...(key === "ownerProfit" || key === "pretaxProfit" ? ["CIS", "IS"] : ["CF"])), prior);
    };
    const flows = Object.fromEntries((Object.keys(flowLabels) as FlowKey[]).map(key => {
      const metric = baseFlows[key];
      return [key, metric ? get(metric) : getSupplemental(key)];
    })) as StatementFlow["flows"];
    if (flows.cfo == null && prior) return null;
    for (const key of required) if (flows[key] == null) throw new Error(`${base.periodEnd} ${scope} ${flowLabels[key]} 원문 대조 실패`);
    if (scope === "OFS") flows.ownerProfit = flows.profit;
    flows.interestReceived = operatingReceipt("Interest", prior);
    flows.dividendReceived = operatingReceipt("Dividends", prior);
    if (flows.dividends == null && verifiedZeroDividend) flows.dividends = 0;
    for (const key of ["ppe", "intangible", "dividends", "buybacks", "financialPurchases", "leasePaid", "interestPaid", "taxPaid"] as const) {
      if (flows[key] != null) flows[key] = Math.abs(flows[key]);
    }
    const openingCash = get("openingCash"), closingCash = get("endingCash");
    if (openingCash == null || closingCash == null) throw new Error(`${base.periodEnd} ${scope} 기초·기말 현금 원문 대조 실패`);
    const generated = audited(account(/^CashFlowsFromUsedInOperations$/, "CF"), prior);
    return { flows, openingCash, closingCash, adjustments: reportedAdjustments(tables, flows.profit, generated) };
  }
  const current = flow(false)!;
  const prior = flow(true);
  const cash = audited(baseAccount("cash"), false);
  if (cash == null) throw new Error(`${base.periodEnd} ${scope} 현금성자산 원문 대조 실패`);
  const shortProducts = audited(account(/^CurrentFinancialAssetsAtAmortisedCost$/, "BS") ?? baseAccount("shortInvestments"), false);
  const longProducts = audited(account(/^NoncurrentFinancialAssetsAtAmortisedCost$|^LongtermDepositsNotClassifiedAsCashEquivalents$/, "BS"), false);
  const debtRows = tables.flatMap(table => table.rows.filter(r => nameOf(r[0] ?? "") === "차입금(사채포함)"));
  const loansAndBonds = debtRows.length === 1 && amount(debtRows[0][1]) === 0 &&
    !["shortDebt", "currentLongDebt", "longDebt", "bonds", "currentBonds"].some(k => (base.values[k as Metric] ?? 0) > 0) ? 0 : null;
  const leaseShort = audited(baseAccount("currentLeases"), false);
  const leaseLong = audited(baseAccount("longLeases"), false);
  const leases = leaseShort != null && leaseLong != null ? leaseShort + leaseLong : null;
  return { year, quarter, end: base.periodEnd, scope, receipt: base.receipt, filedAt: base.filedAt, fetchedAt: base.fetchedAt,
    current, prior, cash, shortProducts, longProducts, loansAndBonds, leases, audit };
}
