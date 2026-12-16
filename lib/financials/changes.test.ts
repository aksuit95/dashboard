import { describe, expect, it } from "vitest";
import { changed, parseChanges } from "./changes";

const ids=new Map([["031330","00000001"]]);
const row={stock_code:"031330",corp_code:"00000001",report_nm:"[기재정정]반기보고서 (2026.06)",rcept_no:"20261215000252",rcept_dt:"20261215"};
const parse=(rows:typeof row[])=>parseChanges(rows,ids,"20261201","20261216");

describe("weekly filing deltas",()=>{
  it("keeps only the latest receipt per issuer and period",()=>{
    const records=parse([row,{...row,rcept_no:"20261215000251"},{...row,stock_code:"000010"},
      {...row,report_nm:"반기보고서 (2025.06)",rcept_no:"20261215000246"}]);
    expect(records.map(r=>r.receipt)).toEqual(["20261215000252","20261215000246"]);
    expect(records[0].quarter).toBe(2);
  });
  it("continues with the missing destination after a partial write",()=>{
    const [f]=parse([row]);
    expect(changed([f],f)).toBe(false);
    expect(changed([],f)).toBe(true);
    expect(changed([{...f,receipt:"20260814002896"}],f)).toBe(true);
    expect(()=>changed([{...f,receipt:"20261216000001"}],f)).toThrow();
  });
  it("rejects mismatched identifiers and out-of-window filings",()=>{
    expect(()=>parse([{...row,corp_code:"00000002"}])).toThrow();
    expect(()=>parse([{...row,rcept_dt:"20261101"}])).toThrow();
  });
});
