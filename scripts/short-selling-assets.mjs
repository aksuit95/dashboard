import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const output = resolve(root, 'public/short-selling-data');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const [name, source] of [['sample', 'examples/short-selling'], ['live', 'data'], ['kosdaq150', 'data/short-selling-kosdaq150']]) {
  const from = resolve(root, source);
  if (!existsSync(resolve(from, 'summary.json'))) continue;
  const target = resolve(output, name);
  await mkdir(target, { recursive: true });
  for (const file of ['summary.json', 'stocks.json', 'market_history.json', 'market_alerts.json']) {
    if (existsSync(resolve(from, file))) await cp(resolve(from, file), resolve(target, file));
  }
  // Keep the original publications in data/. Ship only the six fields read by
  // ShortSellingBoard's three charts, retaining every session and all file metadata.
  const history = resolve(from, 'history');
  if (!existsSync(history)) continue;
  await mkdir(resolve(target, 'history'), { recursive: true });
  for (const file of await readdir(history)) {
    if (!file.endsWith('.json')) continue;
    const source = JSON.parse(await readFile(resolve(history, file), 'utf8'));
    const rows = source.rows.map(({ date, session_status, close, short_value_ratio_pct, balance_ratio_pct, lending_quantity }) =>
      ({ date, session_status, close, short_value_ratio_pct, balance_ratio_pct, lending_quantity }));
    await writeFile(resolve(target, 'history', file), JSON.stringify({ ...source, rows }));
  }
}
