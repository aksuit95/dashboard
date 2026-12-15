import { describe, expect, it } from "vitest";
import { convertDart, rates } from "./dart-fx";
import type { DartAccount } from "./parse";
const csv = ["observation_date,DEXKOUS", ...Array.from({length:1096},(_,i)=>{
  const date = new Date(Date.UTC(2024,0,1+i)).toISOString().slice(0,10);
  return date+","+(date==="2026-09-30"?1500:1300);
})].join("\n");
const row = {sj_div:"BS",currency:"USD",account_id:"ifrs-full_Assets",thstrm_amount:"10"} as DartAccount;
describe("DART USD analysis",()=>{
  it("uses end and YTD rates separately without mutating the filing",async()=>{
    const result=await convertDart([row,{...row,sj_div:"CF"}],2026,3,csv);
    expect(result.rows[0].thstrm_amount).toBe("15000");
    expect(result.rows[1].thstrm_amount).toBe("13007");
    expect(row.thstrm_amount).toBe("10");
    expect(result.note).toContain("DEXKOUS");
  });
  it("rejects incomplete rates and mixed currency",async()=>{
    expect(()=>rates(csv,2027,1)).toThrow();
    await expect(convertDart([row,{...row,currency:"KRW"}],2026,3,csv)).rejects.toThrow();
  });
});
