import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { closeNeeds } from "../../jobs/close-status";
const read = (file:string)=>JSON.parse(readFileSync(file+".json","utf8"));
it("detects partial omissions even with a current date",()=>{
  const date = read("data/sectors/board").latestDate;
  const flags = closeNeeds(date,file=>{
    const value=read(file);
    if (file==="data/value-investing/kospi200") value.stocks[0].data.market=null;
    if (file==="data/sectors/market-caps") value.dates[date]={};
    if (file==="data/minervini/board") delete value.snapshots.kosdaq150;
    return value;
  });
  expect(flags).toMatchObject({value_investing:true,sector_caps:true,minervini:true});
});
