// Run after npm run build. Report raw on-disk sizes, not Vercel billing totals.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const files = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
const cache = new Map();
function bytes(paths) {
  let size = 0;
  for (const path of new Set(paths)) {
    if (!cache.has(path)) cache.set(path, statSync(path).size);
    size += cache.get(path);
  }
  return size;
}
const mb = paths => (bytes(paths) / 1e6).toFixed(2);
for (const dir of ["public", "public/short-selling-data", ".next/static", ".next/server", ".dashboard-build"]) {
  console.log(dir, mb(files(dir)), "MB");
}
const routes = files(".next/server/app").filter(path => path.endsWith(".js.nft.json")).map(path => {
  const trace = JSON.parse(readFileSync(path, "utf8"));
  const paths = trace.files.map(file => resolve(dirname(path), file));
  const route = relative(".next/server/app", path).replaceAll("\\", "/").replace(/\.js\.nft\.json$/, "");
  return { route, paths, size: bytes(paths) };
}).sort((a, b) => b.size - a.size);
console.table(routes.slice(0, 20).map(({ route, paths }) => ({ route, MB: mb(paths) })));
console.log("Unique traced dependencies", mb(routes.flatMap(route => route.paths)), "MB");
for (const [route, required] of Object.entries({
  "stock-changes/page": [".dashboard-build/signal-inputs.json", ".dashboard-build/krx-closes.json"],
  "api/stock-changes/route": [".dashboard-build/signal-inputs.json", ".dashboard-build/krx-closes.json"],
  "api/market-live/route": [".dashboard-build/krx-closes.json"],
  "api/market-live/archive/route": [".dashboard-build/krx-closes.json", ...files("data/market-live-publication").filter(file => file.endsWith(".json"))],
  "api/financials/route": ["data/financials/board.json", "data/financials/kosdaq150.json"],
  "api/investor-flow/route": ["data/investor-flow/board.json"],
})) {
  const trace = routes.find(entry => entry.route === route);
  for (const file of required) {
    if (!trace?.paths.includes(resolve(file))) throw new Error(`${route} missing ${file}`);
  }
}
if (bytes(files("public")) > 40e6 || routes[0].size > 125e6) {
  console.warn("Review static assets or the largest server trace before the next deployment.");
}
