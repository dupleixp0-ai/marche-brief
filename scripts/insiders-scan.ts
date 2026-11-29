// Achats d'initiés sur tout le marché américain → data/insiders-market.json.
// - Appelé chaque matin par collect.ts (budget modeste : la veille + un peu de rattrapage).
// - « npm run insiders:scan » (ou le workflow « Rattrapage initiés ») : rattrapage avec un gros budget.
// Contact SEC lu dans SEC_USER_AGENT (GitHub Secrets) : jamais dans le dépôt.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { scanMarketInsiders, type MarketInsiders, type SourceResult } from "@marche-brief/core";

const file = new URL("../data/insiders-market.json", import.meta.url);

export async function runMarketScan(maxRequests: number): Promise<SourceResult<MarketInsiders>> {
  const prev: SourceResult<MarketInsiders> | null = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  const t0 = Date.now();
  const r = await scanMarketInsiders(prev, { userAgent: process.env.SEC_USER_AGENT ?? "", maxRequests, lookbackDays: Number(process.env.INSIDERS_LOOKBACK ?? 90) });
  if (r.data || !prev) writeFileSync(file, JSON.stringify(r) + "\n");
  const d = r.data;
  console.log(`\nInitiés (tout le marché) : ${r.status} en ${Math.round((Date.now() - t0) / 1000)} s · ${r.source} · ${d?.daysDone.length ?? 0} jours lus · ${d?.buys.length ?? 0} achats${r.error ? ` (${r.error})` : ""}`);
  for (const s of d?.signals.slice(0, 8) ?? []) console.log(`  ${s.ticker.padEnd(6)} ${String(s.score).padStart(3)} ${s.level.padEnd(6)} ${s.buys[0]?.company ?? ""} : ${s.reason}`);
  return r;
}

if (process.argv[1]?.endsWith("insiders-scan.ts")) await runMarketScan(Number(process.env.INSIDERS_BUDGET ?? 20000));
