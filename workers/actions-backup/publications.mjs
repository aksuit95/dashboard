import { calendarCurrent, calendarCollectionRound } from "../../config/calendar-collection.ts";

const cashTickers = ["nasdaq", "sp500", "vix", "sox"];
const treasuryTickers = ["us10y", "us2y"];
const kofiaFields = ["balance", "loans", "including", "excluding", "principal", "nav"];

function currentDate(value, expected) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "") || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error("Missing or invalid publication date");
  }
  return value >= expected;
}

function recent(value, cutoff, now) {
  const observed = Date.parse(value);
  return observed >= cutoff && observed <= now;
}

async function readWindow(response, tail = false) {
  const maxBytes = tail ? 32768 : 4096;
  const buffer = new Uint8Array(maxBytes);
  const reader = response.body.getReader();
  let used = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!tail) {
        const chunk = value.subarray(0, maxBytes - used);
        buffer.set(chunk, used);
        used += chunk.length;
        if (used === maxBytes) break;
      } else {
        const chunk = value.subarray(Math.max(0, value.length - maxBytes));
        const overflow = Math.max(0, used + chunk.length - maxBytes);
        buffer.copyWithin(0, overflow, used);
        used -= overflow;
        buffer.set(chunk, used);
        used += chunk.length;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return new TextDecoder().decode(buffer.subarray(0, used));
}

async function headerDate(file, path, header, date) {
  const response = await file(path);
  if (!response) return false;
  const match = header.exec(await readWindow(response));
  if (!match) throw new Error(`Unexpected snapshot header: ${path}`);
  return match.slice(1).every(value => currentDate(value, date));
}

export async function publicationCurrent(check, round, file, now) {
  async function json(path) {
    const response = await file(path);
    return response ? response.json() : null;
  }
  async function proxy(date) {
    return headerDate(file, "data/proxy-close/board.json",
      /^\s*\{\s*"version"\s*:\s*1\s*,\s*"priceBasis"\s*:\s*"KRX_REGULAR_CLOSE"\s*,\s*"krAsOf"\s*:\s*(?:"[^"]*"|null)\s*,\s*"usAsOf"\s*:\s*"([^"]+)"/, date);
  }

  switch (check.kind) {
    case "short": {
      const path = check.universe === "kospi200" ? "data/summary.json" : "data/short-selling-kosdaq150/summary.json";
      const data = await json(path);
      if (!data) return false;
      if (data.schema_version !== "short-selling.krx-close.v1" || data.universe !== check.universe || data.is_sample !== false) {
        throw new Error(`Unexpected short-selling snapshot: ${path}`);
      }
      return currentDate(data.as_of, check.date);
    }
    case "radar": {
      const board = await headerDate(file, "data/stock-radar/board.json",
        /^\s*\{\s*"version"\s*:\s*2\s*,\s*"exchange"\s*:\s*"KRX"\s*,\s*"priceBasis"\s*:\s*"KRX_REGULAR_CLOSE_1530"\s*,\s*"priceTime"\s*:\s*"(?:15|16):30 KST"\s*,\s*"asOf"\s*:\s*"([^"]+)"\s*,\s*"fetchedAt"\s*:\s*"[^"]+"\s*,\s*"universeAsOf"\s*:\s*"([^"]+)"/, check.date);
      if (!board) return false;
      const breadth = await json("data/index-technical/breadth.json");
      if (!breadth) return false;
      if (breadth.exchange !== "KRX" || breadth.priceBasis !== "KRX_REGULAR_CLOSE_1530") throw new Error("Unexpected KRX breadth snapshot");
      return currentDate(breadth.asOf, check.date);
    }
    case "usSector":
      return headerDate(file, "data/us-sectors/board.json",
        /^\s*\{\s*"schemaVersion"\s*:\s*1\s*,\s*"metricsVersion"\s*:\s*1\s*,\s*"latestDate"\s*:\s*"([^"]+)"\s*,\s*"fetchedAt"\s*:\s*"[^"]+"\s*,\s*"priceBasis"\s*:\s*"US_REGULAR_CLOSE"/, check.date);
    case "proxy":
      return proxy(check.date);
    case "indicators": {
      const targets = [
        ...(check.cashDate ? cashTickers.map(ticker => [ticker, check.cashDate]) : []),
        ...(check.treasuryDate ? treasuryTickers.map(ticker => [ticker, check.treasuryDate]) : []),
      ];
      const ready = await Promise.all(targets.map(async ([ticker, date]) => {
        const data = await json(`public/data/market-indicators-live/${ticker}.meta.json`);
        return data?.status === "ok" && currentDate(data.asOf, date);
      }));
      return ready.every(Boolean) && (!check.proxy || await proxy(check.cashDate));
    }
    case "alerts": {
      const data = await json("data/market_alerts.json");
      if (!data) return false;
      if (data.schema_version !== "market-alerts.v2" || !data.alerts || !data.securities) throw new Error("Unexpected market-alert snapshot");
      return recent(data.observed_at, check.cutoff, now);
    }
    case "liquidity": {
      const data = await json("data/market-liquidity/board.json");
      if (!data) return false;
      if (data.version !== 1 || !["KRX_REGULAR_CLOSE", "KRX_REGULAR_CLOSE_1530"].includes(data.priceBasis) ||
          data.derivativeSession !== "KRX_DAY") {
        throw new Error("Unexpected KRX market liquidity snapshot");
      }
      return ["KOSPI", "KOSDAQ", "totals", "foreign", "volatility", "putCall"].every(key => {
        const date = data[key]?.value?.at(-1)?.date;
        return !!date && currentDate(date, check.date);
      });
    }
    case "kofia": {
      const data = await json("data/market-liquidity/kofia.json");
      if (!data) return false;
      if (data.version !== 1) throw new Error("Unexpected FreeSIS snapshot");
      return kofiaFields.every(key => {
        const series = data[key];
        const date = series?.value?.at(-1)?.date;
        return !!date && series.check?.error === null && recent(series.check.at, check.cutoff, now) && currentDate(date, check.date);
      });
    }
    case "events": {
      const data = await json("data/events/board.json");
      if (!data) return false;
      if (!data.feeds || typeof data.feeds !== "object") throw new Error("Unexpected events snapshot");
      return calendarCurrent(data.feeds, calendarCollectionRound(round.original), now);
    }
    case "pension": {
      const data = await json("data/pension/board.json");
      if (!data) return false;
      if (data.version !== 1 || !Array.isArray(data.rows)) throw new Error("Unexpected pension snapshot");
      return data.month === check.month && recent(data.collectedAt, round.original, now);
    }
    case "etf": {
      const response = await file("data/etf/holdings.json");
      if (!response) return false;
      const footer = /"lastAttempt"\s*:\s*(\{[\s\S]*?\})\s*\}\s*$/.exec(await readWindow(response, true));
      if (!footer) throw new Error("Unexpected ETF snapshot footer");
      const attempt = JSON.parse(footer[1]);
      // A successful cycle can reuse verified holdings already present for the same KRX session.
      return attempt.error === null && currentDate(attempt.expected, check.date);
    }
    default:
      throw new Error("Unknown publication check");
  }
}
