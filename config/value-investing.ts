import shortSelling from "./short-selling.json";
import type { MinerviniUniverse } from "./minervini";

export const valueSectors = ["통신", "인터넷", "IT서비스", "게임", "미디어", "엔터", "레저"] as const;
export type ValueSector = (typeof valueSectors)[number];
export type ValueUniverse = MinerviniUniverse;

export const valueCompanyAliases: Partial<Record<string, readonly string[]>> = {
  "018260": ["삼성SDS", "Samsung SDS"],
  "064400": ["LG CNS", "엘지씨엔에스"],
  "307950": ["Hyundai AutoEver"],
};

// Research coverage. KRX confirms listings and DART confirms issuer identity at collection time.
const additional: Record<ValueSector, string[]> = {
  통신: [],
  인터넷: ["067160", "042000", "181710", "060250", "035600"],
  IT서비스: ["018260", "064400", "307950", "022100", "286940", "035510", "023590", "079940", "093320", "053580"],
  게임: ["462870", "192080", "293490", "112040", "225570", "069080", "095660", "101730", "078340", "194480"],
  미디어: ["035760", "253450"],
  엔터: ["376300"],
  레저: ["034230", "006730", "025980"],
};

export const valueUniverse = valueSectors.flatMap(sector => {
  const presets = sector === "IT서비스" ? [] : shortSelling.sector_presets[sector];
  return [...presets, ...additional[sector]].map(code => ({ code, sector }));
});
