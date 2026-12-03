import shortSelling from "./short-selling.json";
import type { MinerviniUniverse } from "./minervini";

export const valueSectors = ["통신", "인터넷", "게임", "미디어", "엔터", "레저"] as const;
export type ValueSector = (typeof valueSectors)[number];
export type ValueUniverse = MinerviniUniverse;

// Research coverage. KRX confirms listings and DART confirms issuer identity at collection time.
const additional: Record<ValueSector, string[]> = {
  통신: [],
  인터넷: ["067160", "042000"],
  게임: ["462870", "192080", "293490", "112040", "225570", "069080", "095660", "101730", "078340", "194480"],
  미디어: ["035760", "253450"],
  엔터: ["376300"],
  레저: ["034230", "006730", "025980"],
};

export const valueUniverse = valueSectors.flatMap(sector =>
  [...shortSelling.sector_presets[sector], ...additional[sector]].map(code => ({ code, sector })));
