// Backtest du score « Signaux d'initiés » → data/insiders-backtest.json.
// Données : jeux trimestriels officiels de la SEC (« Insider Transactions Data Sets », tous les Form 3/4/5),
// puis cours Yahoo. Pour chaque signal, rendement à 1, 3 et 6 mois comparé au S&P 500 (SPY),
// en entrant le lendemain de la publication (seules les données connues à la date du signal sont utilisées).
// Usage : SEC_USER_AGENT="Nom contact@exemple.org" npm run insiders:backtest
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { yahooFetcher, roleFrom, scoreInsiders, INSIDER_RULES, type InsiderTx, type Bar } from "@marche-brief/core";

const UA = process.env.SEC_USER_AGENT ?? "";
if (!/@/.test(UA)) { console.error("SEC_USER_AGENT manquant : la SEC exige un nom et un e-mail de contact."); process.exit(1); }
const QUARTERS = Number(process.env.QUARTERS ?? 12);
const MAX_TICKERS = Number(process.env.MAX_TICKERS ?? 500);
const cache = "tmp/insiders";
mkdirSync(cache, { recursive: true });

// 1. Jeux trimestriels SEC (mis en cache dans tmp/, non versionné).
const now = new Date();
const quarters: string[] = [];
for (let y = now.getUTCFullYear(), q = Math.floor(now.getUTCMonth() / 3); quarters.length < QUARTERS;) {
  if (--q < 1) { q = 4; y--; }
  quarters.push(`${y}q${q}`);
}
const MON: Record<string, string> = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };
const isoDate = (s: string) => { const m = s.match(/^(\d{2})-([A-Z]{3})-(\d{4})/); return m ? `${m[3]}-${MON[m[2]]}-${m[1]}` : s.slice(0, 10); };
function tsv(file: string): Record<string, string>[] {
  const [head, ...lines] = readFileSync(file, "utf8").split("\n");
  const cols = head.trim().split("\t");
  return lines.filter(Boolean).map((l) => { const v = l.split("\t"); return Object.fromEntries(cols.map((c, i) => [c, (v[i] ?? "").trim()])); });
}

const txs: InsiderTx[] = [];
for (const q of quarters) {
  const dir = `${cache}/${q}`;
  if (!existsSync(`${dir}/NONDERIV_TRANS.tsv`)) {
    const url = `https://www.sec.gov/files/structureddata/data/insider-transactions-data-sets/${q}_form345.zip`;
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (!res.ok) { console.log(`${q} indisponible (HTTP ${res.status})`); continue; }
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}.zip`, Buffer.from(await res.arrayBuffer()));
    execFileSync("unzip", ["-o", "-q", `${dir}.zip`, "SUBMISSION.tsv", "REPORTINGOWNER.tsv", "NONDERIV_TRANS.tsv", "-d", dir]);
    await new Promise((r) => setTimeout(r, 500));
  }
  const sub = new Map(tsv(`${dir}/SUBMISSION.tsv`).filter((r) => r.DOCUMENT_TYPE === "4").map((r) => [r.ACCESSION_NUMBER, r]));
  const owners = new Map<string, { name: string; role: string; rank: number }>();
  for (const r of tsv(`${dir}/REPORTINGOWNER.tsv`)) {
    const rel = r.RPTOWNER_RELATIONSHIP ?? "";
    const ro = roleFrom(r.RPTOWNER_TITLE ?? "", /officer/i.test(rel), /director/i.test(rel), /tenpercent|10%/i.test(rel));
    const prev = owners.get(r.ACCESSION_NUMBER);
    if (!prev || ro.rank > prev.rank) owners.set(r.ACCESSION_NUMBER, { name: r.RPTOWNERNAME, ...ro });
  }
  let n = 0;
  for (const r of tsv(`${dir}/NONDERIV_TRANS.tsv`)) {
    if (r.TRANS_CODE !== "P" && r.TRANS_CODE !== "S") continue; // seules les transactions de marché servent au score
    const s = sub.get(r.ACCESSION_NUMBER), o = owners.get(r.ACCESSION_NUMBER);
    if (!s || !o) continue;
    const ticker = (s.ISSUERTRADINGSYMBOL ?? "").toUpperCase();
    const shares = Number(r.TRANS_SHARES), price = Number(r.TRANS_PRICEPERSHARE);
    if (!/^[A-Z.]{1,6}$/.test(ticker) || !(shares > 0) || !(price > 0)) continue;
    txs.push({ ticker: ticker.replace(".", "-"), insider: o.name, role: o.role, rank: o.rank, date: isoDate(r.TRANS_DATE), code: r.TRANS_CODE, shares, price,
      valueUsd: Math.round(shares * price), plan10b51: s.AFF10B5ONE === "1" || /true/i.test(s.AFF10B5ONE ?? ""), accession: r.ACCESSION_NUMBER, filedAt: isoDate(s.FILING_DATE) });
    n++;
  }
  console.log(`${q} : ${n} transactions de marché`);
}

// 2. Événements : chaque jour de publication avec au moins un achat qui compte (un par action et par semaine).
const byTicker = new Map<string, InsiderTx[]>();
for (const t of txs) (byTicker.get(t.ticker) ?? byTicker.set(t.ticker, []).get(t.ticker)!).push(t);
const candidates = [...byTicker].map(([tk, list]) => ({ tk, list, buys: list.filter((t) => t.code === "P" && !t.plan10b51 && (t.valueUsd ?? 0) >= 50_000) }))
  .filter((x) => x.buys.length).sort((a, b) => b.buys.reduce((s, t) => s + (t.valueUsd ?? 0), 0) - a.buys.reduce((s, t) => s + (t.valueUsd ?? 0), 0)).slice(0, MAX_TICKERS);
console.log(`${txs.length} transactions, ${candidates.length} actions retenues`);

// 3. Cours (Yahoo) et rendements après chaque signal.
const spy = (await yahooFetcher("SPY", "10y").run()).bars;
const spyIdx = new Map(spy.map((b, i) => [b.date, i]));
type Ev = { ticker: string; date: string; score: number; level: string; buyers: number; rank: number; value: number; first: boolean; ex: Record<number, number | null> };
const events: Ev[] = [];
const H = [21, 63, 126];
let done = 0;
for (const c of candidates) {
  let bars: Bar[];
  try { bars = (await yahooFetcher(c.tk, "10y").run()).bars; } catch { continue; }
  await new Promise((r) => setTimeout(r, 200));
  if (++done % 50 === 0) console.log(`cours : ${done}/${candidates.length}`);
  const dates = [...new Set(c.buys.map((t) => t.filedAt))].sort();
  let lastEv = "";
  for (const d of dates) {
    if (lastEv && (Date.parse(d) - Date.parse(lastEv)) / 864e5 < 7) continue;
    const s = scoreInsiders(c.tk, c.list, d);
    if (!s.buys.length) continue;
    const i = bars.findIndex((b) => b.date > d); // entrée à la clôture du lendemain de la publication
    if (i < 0 || bars[i].close < 5) continue;
    const j = spyIdx.get(bars[i].date);
    if (j == null) continue;
    const ex: Record<number, number | null> = {};
    for (const h of H) ex[h] = bars[i + h] && spy[j + h] ? bars[i + h].close / bars[i].close - spy[j + h].close / spy[j].close : null;
    events.push({ ticker: c.tk, date: d, score: s.score, level: s.level, buyers: s.buyers, rank: Math.max(...s.buys.map((b) => b.rank)), value: s.buyValue, first: s.reason.includes("premier achat"), ex });
    lastEv = d;
  }
}

// 4. Résultats par groupe et par moitié de période (validation hors échantillon).
const mid = [...events].map((e) => e.date).sort()[Math.floor(events.length / 2)] ?? "";
const stat = (list: Ev[]) => Object.fromEntries(H.map((h) => {
  const v = list.map((e) => e.ex[h]).filter((x): x is number => x != null);
  const sorted = [...v].sort((a, b) => a - b);
  return [h, { n: v.length, avg: v.reduce((s, x) => s + x, 0) / (v.length || 1), median: sorted[Math.floor(sorted.length / 2)] ?? 0, hit: v.filter((x) => x > 0).length / (v.length || 1) }];
}));
const groups: Record<string, (e: Ev) => boolean> = {
  "Tous les achats": () => true,
  "Score fort (≥ 60)": (e) => e.level === "fort",
  "Score moyen (30–59)": (e) => e.level === "moyen",
  "Score faible (< 30)": (e) => e.level === "faible",
  "Achat groupé (3 initiés ou plus)": (e) => e.buyers >= 3,
  "CEO / CFO / président": (e) => e.rank === 3,
  "Administrateur seulement": (e) => e.rank <= 1,
  "Montant ≥ 1 M$": (e) => e.value >= 1e6,
  "Premier achat depuis 1 an": (e) => e.first,
};
const result = {
  generatedAt: new Date().toISOString(), quarters: quarters.slice().reverse(), events: events.length, tickers: new Set(events.map((e) => e.ticker)).size,
  from: [...events].map((e) => e.date).sort()[0], to: [...events].map((e) => e.date).sort().at(-1), rules: INSIDER_RULES,
  groups: Object.entries(groups).map(([name, f]) => ({ name, all: stat(events.filter(f)), half1: stat(events.filter((e) => f(e) && e.date < mid)), half2: stat(events.filter((e) => f(e) && e.date >= mid)) })),
};
writeFileSync("data/insiders-backtest.json", JSON.stringify(result, null, 1) + "\n");
const pc = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)} %`;
console.log(`\n${result.events} signaux, ${result.tickers} actions, ${result.from} → ${result.to} (écart vs S&P 500 ; 1re / 2e moitié à 3 mois)`);
for (const g of result.groups) {
  const a = g.all;
  console.log(`${g.name.padEnd(34)} n=${String(a[63].n).padStart(5)} · 1 mois ${pc(a[21].avg)} · 3 mois ${pc(a[63].avg)} (médiane ${pc(a[63].median)}, ${Math.round(a[63].hit * 100)} % gagnants) · 6 mois ${pc(a[126].avg)} | ${pc(g.half1[63].avg)} / ${pc(g.half2[63].avg)}`);
}
