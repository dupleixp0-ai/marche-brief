// Collecte les données et écrit data/snapshot.json (+ journal d'erreurs).
// Usage : npm run collect
import { readFileSync, writeFileSync, existsSync, appendFileSync, readdirSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { collectSnapshot, evaluateTrackRecord, collectInsiders, type SourceResult, type InsidersData, type Snapshot, type ArchivedDay } from "@marche-brief/core";
import { sendDailyEmail } from "./email";
import { runMarketScan } from "./insiders-scan";

const root = new URL("../", import.meta.url);
const path = (p: string) => new URL(p, root);

const watchlist = JSON.parse(readFileSync(path("config/watchlist.json"), "utf8"));
const symbols: string[] = [...watchlist.etfs, ...watchlist.stocks].map((v: { ticker: string }) => v.ticker);

const snapFile = path("data/snapshot.json");
const previous: Snapshot | null = existsSync(snapFile) ? JSON.parse(readFileSync(snapFile, "utf8")) : null;

// Clés lues dans l'environnement (GitHub Secrets) — jamais dans le dépôt.
const names = Object.fromEntries([...watchlist.etfs, ...watchlist.stocks].map((v: { ticker: string; name?: string; sector?: string }) => [v.ticker, v.name ?? v.sector ?? ""]));
const snap = await collectSnapshot(symbols, previous, {
  finnhubKey: process.env.FINNHUB_API_KEY,
  companyNews: true,
  intraday: true,
  anthropic: process.env.ANTHROPIC_API_KEY ? new Anthropic() : null,
  names,
  universe: JSON.parse(readFileSync(path("config/universe.json"), "utf8")),
  // Statistiques de l'étude « moment d'entrée » (npm run timing).
  timingStats: existsSync(path("data/timing.json")) ? JSON.parse(readFileSync(path("data/timing.json"), "utf8")).stats : undefined,
});
writeFileSync(snapFile, JSON.stringify(snap, null, 1) + "\n");

// Archive des recommandations du jour (data/history/AAAA-MM-JJ.json).
const day = snap.generatedAt.slice(0, 10);
const archive = Object.fromEntries(Object.entries(snap.scores).map(([k, v]) =>
  [k, { score: v.score, decision: v.decision, confidence: v.confidence, asOf: v.asOf, close: snap.prices[k]?.data?.bars.at(-1)?.close }]));
writeFileSync(path(`data/history/${day}.json`), JSON.stringify({ generatedAt: snap.generatedAt, recommendations: archive }, null, 1) + "\n");

// Taux de réussite réel : recommandations archivées vs cours 21 séances plus tard.
const history: ArchivedDay[] = readdirSync(path("data/history/"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(path(`data/history/${f}`), "utf8")));
const priceMap: Record<string, { date: string; close: number }[]> = Object.fromEntries(Object.entries(snap.prices).map(([k, r]) => [k, r.data?.bars ?? []]));
priceMap.SPY ??= snap.market.spx.data?.bars ?? []; // référence : S&P 500
writeFileSync(path("data/track-record.json"), JSON.stringify(evaluateTrackRecord(history, priceMap), null, 1) + "\n");

// Résumé console + journal des sources en échec.
const all = { ...snap.market, news: snap.news, brief: snap.brief, ...(snap.discoveries ? { discoveries: snap.discoveries } : {}), ...snap.prices } as Record<string, { status: string; source: string; error?: string }>;
const problems: string[] = [];
for (const [k, r] of Object.entries(all)) {
  const sc = snap.scores[k];
  console.log(`${r.status.padEnd(8)} ${k.padEnd(10)} ${r.source.padEnd(14)} ${sc ? `${sc.score} ${sc.decision}` : ""}`);
  if (r.status !== "ok") problems.push(`${snap.generatedAt} ${k} ${r.status} ${r.error ?? ""}`);
}
if (problems.length) appendFileSync(path(`data/logs/${snap.generatedAt.slice(0, 10)}.log`), problems.join("\n") + "\n");

if (snap.discoveries?.data) {
  const d = snap.discoveries.data;
  console.log(`\nDécouvertes : ${d.scanned} analysées, ${d.excluded.length} exclues`);
  console.log(`  Actions : ${d.stocks.slice(0, 5).map((x) => `${x.ticker} ${x.score}`).join(", ")}`);
  console.log(`  ETF     : ${d.etfs.slice(0, 5).map((x) => `${x.ticker} ${x.score}`).join(", ")}`);
  for (const e of d.excluded) console.log(`  exclue ${e.ticker} : ${e.reason}`);
}

// Signaux d'initiés (SEC EDGAR, Form 4) : actions américaines suivies uniquement (pas de « . » dans le symbole).
// Le contact exigé par la SEC est lu dans SEC_USER_AGENT (GitHub Secrets). Sans lui : données précédentes, état « erreur ».
const insFile = path("data/insiders.json");
const insPrev: SourceResult<InsidersData> | null = existsSync(insFile) ? JSON.parse(readFileSync(insFile, "utf8")) : null;
// Watchlist d'abord (prioritaire dans le budget de requêtes), puis les actions américaines de l'univers des découvertes.
const universeUs: string[] = JSON.parse(readFileSync(path("config/universe.json"), "utf8")).items
  .filter((i: { type: string; country: string }) => i.type === "stock" && i.country === "US").map((i: { ticker: string }) => i.ticker);
const usStocks: string[] = [...new Set([...watchlist.stocks.map((v: { ticker: string }) => v.ticker), ...universeUs])].filter((t) => !t.includes("."));
const t0 = Date.now();
const ins = await collectInsiders(usStocks, insPrev, { userAgent: process.env.SEC_USER_AGENT ?? "" });
if (ins.data || !insPrev) writeFileSync(insFile, JSON.stringify(ins) + "\n");
console.log(`\nInitiés : ${ins.status} en ${Math.round((Date.now() - t0) / 1000)} s${ins.error ? ` (${ins.error})` : ""}`);
for (const s of ins.data?.signals.filter((x) => x.score > 0).slice(0, 5) ?? []) console.log(`  ${s.ticker} ${s.score} ${s.level} : ${s.reason}`);
if (ins.status !== "ok") appendFileSync(path(`data/logs/${snap.generatedAt.slice(0, 10)}.log`), `${snap.generatedAt} insiders ${ins.status} ${ins.error ?? ""}\n`);

// Achats d'initiés sur tout le marché américain (index quotidien SEC) : la veille d'abord, puis rattrapage.
const mk = await runMarketScan(Number(process.env.INSIDERS_BUDGET ?? 2500));
if (mk.status !== "ok") appendFileSync(path(`data/logs/${snap.generatedAt.slice(0, 10)}.log`), `${snap.generatedAt} insiders-market ${mk.status} ${mk.error ?? ""}\n`);

// E-mail de 9h15 (envoyé seulement si SEND_EMAIL=true : job quotidien).
await sendDailyEmail(snap, previous);
