import { describe, expect, it } from "vitest";
import { needsOperatingReceiptOriginal, normalizeApiReport, type ApiAccount } from "./dart-api";
import { detailedPeerCashAdjustments, peerCashOutflows, peerDebtCarryingBalances, peerFinancialProducts, peerFundingBalances, peerFundingNoteBalances, peerIntangibleCashPurchase, peerLiabilityCategories, peerOperatingReceipts, peerReconciledDebtAmounts, peerZeroFundingBalances } from "./dart";
import { supplementSameValueFiling } from "./report-data";

const now = new Date("2026-12-02T04:00:00Z");
const corpCode = "01234567";

it("reconciles the current carrying amount without using fair value or the prior-year lease columns", () => {
  const note={context:"부채의 공정가치측정에 대한 공시 당분기말 (단위 : 원)",rows:[
    ["구분","장부금액","공정가치"],["차입금(사채 포함)","110","120"],
  ]};
  const lease={context:"보고기간 종료일 현재 연결재무상태표에 인식된 리스부채 금액은 다음과 같습니다. (단위 : 원)",rows:[
    ["구분","전기말","당분기말"],["유동리스부채","9","4"],["비유동리스부채","11","6"],
  ]};
  const face=[{label:"단기차입금",id:"ShorttermBorrowings",won:50},{label:"장기차입금",id:"LongtermBorrowings",won:60}];
  expect(peerReconciledDebtAmounts([note,lease],face)).toEqual({loans:110,leases:10});
  note.rows[1][1]="109";
  expect(peerReconciledDebtAmounts([note],face).loans).toBeNull();
});

it("reconciles current financing liabilities but keeps unclassified debt out of exact borrowing", () => {
  const note = { context: "재무활동에서 생기는 부채의 조정에 관한 공시 당분기 (단위 : 천원)", rows: [
    ["", "", "기초", "차입", "상환", "기말"],
    ["재무활동에서 생기는 부채", "리스 부채", "0", "0", "0", "0"],
    ["단기차입금", "2,000,000", "2,000,000", "(2,000,000)", "2,000,000"],
    ["기타금융부채", "839,800", "0", "0", "839,800"],
    ["재무활동에서 생기는 부채 합계", "2,839,800", "2,000,000", "(2,000,000)", "2,839,800"],
  ] };
  expect(peerFundingNoteBalances([note], {loans:[2_000_000_000],leases:[]})).toEqual({loans:null,leases:0,maximum:2_839_800_500});
  expect(peerFundingNoteBalances([note], {loans:[2_000_000_000,10_000_000],leases:[]}).maximum).toBeNull();
  note.rows[3][0] = "임대보증금";
  expect(peerFundingNoteBalances([note], {loans:[2_000_000_000],leases:[]}).loans).toBe(2_000_000_000);
  expect(peerFundingNoteBalances([{...note,context:note.context.replace("당분기","전분기")}],{loans:[2_000_000_000],leases:[]}).maximum).toBeNull();
});

it("accepts current, whole-balance zero disclosures in the selected scope", () => {
  const note = `<TITLE>3. 연결재무제표 주석</TITLE>
    <P>당기말 현재 연결회사가 보유한 차입금 내역은 없습니다.</P>
    <TITLE>4. 재무제표</TITLE><TITLE>5. 재무제표 주석</TITLE>
    <P>당기말 현재 회사가 인식한 사용권자산 및 리스부채는 없습니다.</P>
    <P>당기말 현재 해당 계약상 차입금은 없습니다.</P>
    <TITLE>6. 배당에 관한 사항</TITLE>`;
  expect(peerZeroFundingBalances(note,"CFS",true,[])).toMatchObject({loans:expect.stringContaining("차입금"),leases:null});
  expect(peerZeroFundingBalances(note,"OFS",true,[])).toMatchObject({loans:null,leases:expect.stringContaining("리스부채")});
  expect(peerZeroFundingBalances(note,"OFS",false,[])).toEqual({loans:null,leases:null});
  const rows=[["","공시금액"],["차입금(사채 포함)","0"]];
  const table={context:"차입금에 대한 세부 정보 당분기말 (단위 : 원)",rows};
  expect(peerZeroFundingBalances("", "OFS", false, [table]).loans).toContain("차입금");
  expect(peerZeroFundingBalances("", "OFS", false, [{...table,context:table.context.replace("당분기말","전기말")}]).loans).toBeNull();
  expect(peerZeroFundingBalances("", "OFS", false, [{...table,rows:[["단기차입금","0"]]}]).loans).toBeNull();
});

it("reconciles separate noncash cost and income subtotals without counting them twice", () => {
  const table = {
    context: "영업활동현금흐름 당분기 (단위 : 원)",
    rows: [
      ["당기순이익", "100"], ["현금의 유출 없는 비용 등의 가산", "60"],
      ["감가상각비", "40"], ["이자비용", "20"],
      ["현금의 유입 없는 수익 등의 차감", "(10)"], ["유형자산처분이익", "(10)"],
      ["운전자본의 증가(감소)", "(5)"], ["매출채권 증감", "(5)"], ["영업에서 창출된 현금", "145"],
    ],
  };
  const cash = { profit: 100, pretax: null, generated: 145, noncash: null, working: null, cfo: 145 };
  expect(detailedPeerCashAdjustments([table], undefined, "CFS", "2026-09-30", false, cash))
    .toMatchObject({ depreciation: 40, other: -10, workingCapital: -5 });
  table.rows[3][1] = "19";
  expect(detailedPeerCashAdjustments([table], undefined, "CFS", "2026-09-30", false, cash)).toBeNull();
});

it("uses carrying balances from the current notes and rejects an inconsistent subtotal or an earlier period", () => {
  const debt = { context:"차입금에 대한 세부 정보 당분기말 (단위 : 원)", rows: [
    ["", "공시금액"], ["차입금(사채 포함)", "300"], ["단기차입금", "100"], ["장기사채", "200"],
  ] };
  const lease = { context:"리스부채의 유동 및 비유동 구분 당분기말 (단위 : 원)", rows: [
    ["", "공시금액"], ["유동 리스부채", "20"], ["비유동 리스부채", "30"], ["리스부채 합계", "50"],
  ] };
  expect(peerDebtCarryingBalances([debt, lease], {loans:[100,200], leases:[20]})).toEqual({loans:300, leases:50});
  expect(peerDebtCarryingBalances([{...debt, context:debt.context.replace("당분기말","전기말")},lease], {loans:[],leases:[51]}))
    .toEqual({loans:null,leases:null});
  debt.rows[1][1] = "301";
  expect(peerDebtCarryingBalances([debt], {loans:[],leases:[]})).toEqual({loans:null,leases:null});
});
function account(statement: string, id: string, name: string, current: string, prior: string): ApiAccount {
  return { rcept_no: "20260318001170", reprt_code: "11011", bsns_year: "2025", corp_code: corpCode, sj_div: statement,
    account_id: "ifrs-full_" + id, account_nm: name, thstrm_amount: current, frmtrm_amount: prior, currency: "KRW", fs_div: "OFS" };
}

const api = [
  account("CIS", "ProfitLoss", "당기순손익", "20000", "15000"),
  account("CF", "CashFlowsFromUsedInOperatingActivities", "Ⅰ.영업활동현금흐름", "13000", "18000"),
  account("CF", "InterestReceivedClassifiedAsOperatingActivities", "2.이자의 수취", "-2000", "-1000"),
  account("CF", "DividendsReceivedClassifiedAsOperatingActivities", "4.배당금수취", "-7000", "-3000"),
];

it("does not fill a claimed zero when the same filing has a positive debt or lease balance", () => {
  const zeroNotes = `<TITLE>5. 재무제표 주석</TITLE>
    <P>당기말 현재 당사의 차입금은 없습니다.</P>
    <P>당기말 현재 당사의 리스부채는 없습니다.</P>
    <TITLE>6. 배당에 관한 사항</TITLE>`;
  const reported = normalizeApiReport(api,corpCode,2025,4,"OFS",now,{xml:zeroNotes,enrichNotes:true});
  expect(reported).toMatchObject({loansAndBonds:0,leases:0});
  const conflicting = normalizeApiReport([...api,
    account("BS","CurrentBondsIssuedAndCurrentPortionOfNoncurrentBondsIssued","유동사채","100","0"),
    account("BS","CurrentLeaseLiabilities","유동리스부채","200","0"),
  ],corpCode,2025,4,"OFS",now,{xml:zeroNotes,enrichNotes:true});
  expect(conflicting.loansAndBonds).toBeNull();
  expect(conflicting.leases).toBeNull();
});

const xml = `<TITLE>4-4. 현금흐름표</TITLE><TABLE>
  <TR><TD>제1기 2025.01.01 부터 2025.12.31 까지</TD></TR>
  <TR><TD>제0기 2024.01.01 부터 2024.12.31 까지</TD></TR>
  <TR><TD>(단위 : 원)</TD></TR>
  <TR><TD>Ⅰ.영업활동현금흐름</TD><TD>13,000</TD><TD>18,000</TD></TR>
  <TR><TD>2.이자의 수취</TD><TD>2,000</TD><TD>1,000</TD></TR>
  <TR><TD>5.배당금의 수취</TD><TD>7,000</TD><TD>(3,000)</TD></TR>
  <TR><TD>Ⅱ.투자활동현금흐름</TD><TD>500</TD><TD>800</TD></TR>
  </TABLE><TITLE>5. 재무제표 주석</TITLE>`;

describe("DART 영업활동 이자·배당 수취", () => {
  it("번호 표기가 다른 계정도 원문의 실제 부호로 매핑하고 전기 음수 수취를 유지한다", () => {
    expect(needsOperatingReceiptOriginal(api)).toBe(true);
    const report = normalizeApiReport(api, corpCode, 2025, 4, "OFS", now, { xml });
    expect(report.current.flows).toMatchObject({ cfo: 13000, interestReceived: 2000, dividendReceived: 7000 });
    expect(report.prior?.flows).toMatchObject({ interestReceived: 1000, dividendReceived: -3000 });
  });

  it("보고기간이 다르거나 원문 확인이 안 된 음수 수취와 다른 활동의 수취를 구분한다", () => {
    const investing = { ...api[3], account_id: "ifrs-full_DividendsReceivedClassifiedAsInvestingActivities" };
    const report = normalizeApiReport([...api.slice(0, 3), investing], corpCode, 2025, 4, "OFS", now, { xml: xml.replace("2025.12.31", "2026.12.31") });
    expect(report.current.flows).toMatchObject({ cfo: 13000, interestReceived: null, dividendReceived: 0 });
    expect(report.prior?.flows.interestReceived).toBeNull();
  });

  it("원문 수취 부호가 합계와 충돌하면 대사가 맞는 유일한 부호를 확인한다", () => {
    const withOperatingSubtotals = xml
      .replace("<TR><TD>2.이자의 수취", "<TR><TD>영업에서 창출된 현금</TD><TD>5,000</TD><TD>26,000</TD></TR><TR><TD>2.이자의 수취")
      .replace("<TD>7,000</TD>", "<TD>(7,000)</TD>")
      .replace("<TR><TD>Ⅱ.투자활동현금흐름", "<TR><TD>이자의 지급</TD><TD>(500)</TD><TD>(3,000)</TD></TR><TR><TD>법인세의 납부</TD><TD>(500)</TD><TD>(3,000)</TD></TR><TR><TD>Ⅱ.투자활동현금흐름");
    const report = normalizeApiReport(api, corpCode, 2025, 4, "OFS", now, { xml: withOperatingSubtotals });
    expect(report.current.flows.dividendReceived).toBe(7000);
    expect(report.prior?.flows.dividendReceived).toBe(-3000);
  });

  it("분리 공시한 유형·무형 취득 계정을 합하고 투자부동산은 제외한다", () => {
    const report = normalizeApiReport([...api,
      account("CF", "PurchaseOfLand", "토지의 취득", "-700", "0"),
      account("CF", "PurchaseOfMachinery", "기계장치의 취득", "100", "0"),
      account("CF", "PurchaseOfConstructionInProgress", "건설중인자산의 취득", "200", "0"),
      account("CF", "PurchaseOfInvestmentProperty", "투자부동산의 취득", "9000", "0"),
      account("CF", "PurchaseOfComputerSoftware", "컴퓨터소프트웨어의 취득", "300", "0"),
      account("CF", "PurchaseOfOtherIntangibleAssets", "기타무형자산의 취득", "80", "0"),
    ], corpCode, 2025, 4, "OFS", now);
    expect(report.current.flows).toMatchObject({ ppe: 1000, intangible: 380 });
  });

  it("재무상태표와 현금 대사가 모두 일치하는 경우 기초 현금과 환율효과의 뒤바뀐 값을 복구한다", () => {
    const report = normalizeApiReport([...api,
      account("BS", "CashAndCashEquivalents", "현금및현금성자산", "12602", "100"),
      account("CF", "CashAndCashEquivalentsAtBeginningOfPeriodCf", "기초현금및현금성자산", "2", "0"),
      account("CF", "CashAndCashEquivalentsAtEndOfPeriodCf", "기말현금및현금성자산", "12602", "100"),
      account("CF", "EffectOfExchangeRateChangesOnCashAndCashEquivalents", "현금및현금성자산에 대한 환율변동효과", "100", "0"),
      account("CF", "CashFlowsFromUsedInInvestingActivities", "투자활동현금흐름", "-200", "0"),
      account("CF", "CashFlowsFromUsedInFinancingActivities", "재무활동현금흐름", "-100", "0"),
      account("CF", "custom", "매각예정자산에 포함된 현금및현금성자산", "-200", "0"),
    ], corpCode, 2025, 4, "OFS", now);
    expect(report.current).toMatchObject({ openingCash: 100, closingCash: 12602, heldForSaleCash: -200, flows: { fx: 2 } });
  });
});

describe("DART 결측 보완", () => {
  it("같은 접수번호와 보고 범위에서 확인한 값을 보존하고 정정 공시의 숫자를 섞지 않는다", () => {
    const report = normalizeApiReport(api, corpCode, 2025, 4, "OFS", now);
    const prior = normalizeApiReport(api, corpCode, 2025, 4, "OFS", now, { xml });
    const evidence = { ...prior, longProducts: 1000 };
    expect(supplementSameValueFiling(report, evidence)).toMatchObject({
      longProducts: 1000, current: { flows: { cfo: 13000, interestReceived: 2000 } },
    });
    expect(supplementSameValueFiling(report, { ...evidence, scope: "CFS" })).toBe(report);
    expect(supplementSameValueFiling(report, { ...evidence, receipt: "20260319001170" })).toBe(report);
    expect(supplementSameValueFiling(report, { ...evidence, current: { ...evidence.current,
      flows: { ...evidence.current.flows, cfo: 13001 } } })).toBe(report);
  });
  it("당기·전기 주석을 구분하고 대사로 검증한 비현금 조정과 운전자본만 사용한다", () => {
    const notes = [{
      context: "영업활동현금흐름 당기 (단위 : 원)",
      rows: [["당기순이익", "20"], ["조정항목:", ""], ["감가상각비", "15"], ["이자비용", "3"], ["기타 조정", "2"],
        ["순운전자본의 변동:", ""], ["매출채권 변동", "-5"], ["합계", "35"]],
    }];
    const bridge = { profit: 20, pretax: null, generated: 35, noncash: null, working: null, cfo: 34 };
    expect(detailedPeerCashAdjustments(notes, undefined, "OFS", "2025-12-31", false, bridge))
      .toMatchObject({ depreciation: 15, other: 2, workingCapital: -5 });
    expect(detailedPeerCashAdjustments(notes, undefined, "OFS", "2025-12-31", true, bridge)).toBeNull();
    expect(detailedPeerCashAdjustments(notes, undefined, "OFS", "2025-12-31", false, { ...bridge, generated: 70 })).toBeNull();
  });

  it("재무활동 금액이 맞고 취득을 숨길 합산 계정이 없을 때 현금 매입 부재를 확인한다", () => {
    const statement = xml.replace("</TABLE>", `<TR><TD>Ⅲ.재무활동현금흐름</TD><TD>(10)</TD><TD>(15)</TD></TR>
      <TR><TD>차입금의 상환</TD><TD>(10)</TD><TD>(15)</TD></TR>
      <TR><TD>현금및현금성자산의 환율변동효과</TD><TD>30</TD><TD>50</TD></TR></TABLE>`);
    expect(peerCashOutflows(statement, "OFS", "2025-12-31")?.("buybacks", false, -10, false)).toBe(0);
    expect(peerCashOutflows(statement.replace("차입금의 상환", "기타재무활동으로 인한 현금유출"), "OFS", "2025-12-31")
      ?.("buybacks", false, -10, false)).toBeNull();
  });

  it("기타금융자산에 포함된 예금만 추출하고 대여금은 제외한다", () => {
    const notes = [{ context: "(단위 : 천원)", rows: [
      ["구분", "당분기말", "전기말"], ["단기금융상품", "50", "60"], ["장기금융상품", "23", "27"], ["대여금", "100", "120"],
    ] }];
    expect(peerFinancialProducts(notes)).toEqual({ short: 50000, long: 23000 });
  });

  it("조달부채 조정표의 합계와 재무상태표가 맞을 때 차입금과 리스부채를 확인한다", () => {
    const table = { context: "재무활동에서 생기는 부채의 조정에 관한 공시 당분기 (단위 : 천원)", rows: [
      ["", "재무활동에서 생기는 부채 합계"], ["", "장기차입금", "리스부채"], ["분기말", "100", "60", "30", "190"],
    ] };
    const face = { loans: [100000, 60000], leases: [30000] };
    expect(peerFundingBalances([table], face)).toEqual({ loans: 160000, leases: 30000 });
    expect(peerFundingBalances([table], { ...face, loans: [150000] })).toBeNull();
    expect(peerFundingBalances([{ ...table, context: table.context.replace("당분기", "전분기") }], face)).toBeNull();
  });

  it("금융부채 범주별 장부금액에서 매입채무를 제외하고 차입금과 리스만 취한다", () => {
    const notes = [{ context: "금융부채의 범주별 공시 당분기말 (단위 : 천원)", rows: [
      ["", "상각후원가측정금융부채", "금융부채의 범주 합계"],
      ["매입채무", "50", "50"], ["장기차입금", "35", "35"], ["리스부채", "15", "15"], ["금융부채", "100", "100"],
    ] }];
    expect(peerLiabilityCategories(notes, { loans: [35000], leases: [15000] })).toEqual({ loans: 35000, leases: 15000 });
    expect(peerLiabilityCategories(notes, { loans: [45000], leases: [15000] })).toEqual({ loans: null, leases: 15000 });
    expect(peerLiabilityCategories([{...notes[0],rows:notes[0].rows.slice(1)}], { loans: [35000], leases: [15000] }))
      .toEqual({ loans: null, leases: null });
  });

  it("재무활동 유출을 양수로 표시한 경우 원문 소계와 대조한 뒤 부호를 정한다", () => {
    const statement = xml.replace("</TABLE>", `
      <TR><TD>재무활동현금흐름</TD><TD>(10)</TD><TD>(15)</TD></TR>
      <TR><TD>재무활동으로 인한 현금유입액</TD><TD>2</TD><TD>5</TD></TR>
      <TR><TD>단기차입금의 차입</TD><TD>2</TD><TD>5</TD></TR>
      <TR><TD>재무활동으로 인한 현금유출액</TD><TD>(12)</TD><TD>(20)</TD></TR>
      <TR><TD>자기주식의 취득</TD><TD>8</TD><TD>0</TD></TR>
      <TR><TD>단기차입금의 상환</TD><TD>4</TD><TD>20</TD></TR>
      <TR><TD>현금및현금성자산의 증가</TD><TD>10</TD><TD>0</TD></TR></TABLE>`);
    expect(peerCashOutflows(statement,"OFS","2025-12-31")?.("buybacks",false,-10,false)).toBe(8);
    expect(peerCashOutflows(statement.replace("<TD>8</TD>","<TD>9</TD>"),"OFS","2025-12-31")?.("buybacks",false,-10,false)).toBeNull();
  });

  it("원문에 있는 영업활동 세부 항목 또는 투자활동 합계가 맞을 때만 빠진 수치를 보완한다", () => {
    const statement = xml.replace(/<TR><TD>2\.이자의 수취[\s\S]*?<\/TABLE>/, `
      <TR><TD>영업으로부터 창출된 현금</TD><TD>10,000</TD><TD>12,000</TD></TR>
      <TR><TD>이자수취</TD><TD>4,000</TD><TD>7,000</TD></TR>
      <TR><TD>법인세 납부</TD><TD>(1,000)</TD><TD>(1,000)</TD></TR>
      <TR><TD>투자활동현금흐름</TD><TD>(500)</TD><TD>(800)</TD></TR>
      <TR><TD>유형자산의 취득</TD><TD>(500)</TD><TD>(800)</TD></TR>
      <TR><TD>재무활동현금흐름</TD><TD>0</TD><TD>0</TD></TR></TABLE>`);
    expect(peerOperatingReceipts(statement, "OFS", "2025-12-31", false, 13000)).toEqual({ interestReceived: 4000, dividendReceived: 0, generated: 10000 });
    expect(peerOperatingReceipts(statement, "OFS", "2025-12-31", false, 13001)).toBeNull();
    expect(peerIntangibleCashPurchase(statement, "OFS", "2025-12-31", false, -500)).toBe(0);
    expect(peerIntangibleCashPurchase(statement.replace("유형자산의 취득", "기타투자활동 현금유출"), "OFS", "2025-12-31", false, -500)).toBeNull();
  });
});
