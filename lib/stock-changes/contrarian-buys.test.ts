import { expect, it } from "vitest";
import { contrarianBuys, selectContrarian } from "./contrarian-buys";

const dates = ["2026-11-02","2026-11-03","2026-11-04","2026-11-05","2026-11-06"];
const flows = dates.map((date,i) => ({date, foreign:i === 4 ? -4 : 1, institution:i === 4 ? 3 : -1}));
const pick = (rs?:number, change=-4, points=flows) => contrarianBuys(
  [{rank:1,stock:{code:"A",change},trend:rs===undefined?undefined:{rs}}],
  dates[4], dates, new Map([["A",points]]),
);
it("uses five-day totals, includes zero foreign flow and exact thresholds",()=>{
  expect(pick(70).withRS[0]).toMatchObject({foreign:0,institution:-1});
  expect(pick(69.99).withRS).toHaveLength(0);
  expect(pick().base).toHaveLength(1);
  expect(pick().withRS).toHaveLength(0);
  expect(pick(90,-3.99).base).toHaveLength(0);
});
it("rejects gaps, duplicates, invalid flows, neutral institutions and foreign sales",()=>{
  for(const rows of [flows.slice(1), [...flows,flows[0]], flows.map(p=>({...p,foreign:NaN})),
    flows.map(p=>({...p,institution:0})), flows.map(p=>({...p,foreign:-1}))]){
    expect(pick(90,-5,rows).base).toHaveLength(0);
  }
  expect(pick(70,-4,[...flows,{date:"2026-11-09",institution:100,foreign:-100}])).toEqual(pick(70));
});

it("mirrors the cumulative price and flow conditions for five-session signals", () => {
  const screen = (side: "buy" | "sell", change: number, institution: number, foreign: number) =>
    selectContrarian([{ rank: 3, stock: { code: "A", change } }], dates[4], dates,
      new Map([["A", dates.map(date => ({ date, institution, foreign }))]]), side, 8).base;
  expect(screen("buy", -8, -1, 0)).toHaveLength(1);
  expect(screen("sell", 8, 1, 0)).toHaveLength(1);
  expect(screen("sell", 7.99, 1, -1)).toHaveLength(0);
  expect(screen("sell", 8, 0, -1)).toHaveLength(0);
  expect(screen("sell", 8, 1, 1)).toHaveLength(0);
  expect(screen("buy", -7.99, -1, 0)).toHaveLength(0);
});
