// Achats d'initiés sur TOUT le marché américain, pas seulement les actions suivies.
// Source : index quotidien officiel de la SEC (toutes les déclarations du jour), puis lecture de chaque Form 4.
// On ne garde que les achats sur le marché (code P, hors plan 10b5-1) au-dessus d'un montant minimum.
// Collecte par jour, du plus récent au plus ancien, avec un budget de requêtes : le rattrapage se fait en plusieurs passes.
import { fetchText } from "../adapters/http";
import type { SourceResult } from "../types";
import { parseForm4, type InsiderTx } from "./form4";
import { isSignalBuy, isVisibleSignal, scoreInsiders, type InsiderSignal } from "./score";

export interface MarketInsiders {
  generatedAt: string;
  /** Jours entièrement lus (AAAA-MM-JJ). */
  daysDone: string[];
  /** Jour en cours de lecture (budget atteint) : déclarations déjà lues. */
  partial: { date: string; seen: string[] } | null;
  /** Achats retenus, tous émetteurs confondus. */
  buys: InsiderTx[];
  /** Signaux sur 30 jours des sociétés avec achats (pour l'e-mail). */
  signals: InsiderSignal[];
  /** Place de cotation déclarée à la SEC par symbole (Nasdaq, NYSE, OTC, CBOE ; null si aucune). */
  exchanges?: Record<string, string | null>;
}

/** Fichier officiel SEC company_tickers_exchange.json → symbole : place de cotation. */
export function parseExchangeMap(json: string): Record<string, string | null> {
  const o = JSON.parse(json) as { fields: string[]; data: (string | number | null)[][] };
  const it = o.fields.indexOf("ticker"), ie = o.fields.indexOf("exchange");
  return Object.fromEntries(o.data.filter((r) => typeof r[it] === "string").map((r) => [String(r[it]).toUpperCase().replace(".", "-"), (r[ie] as string | null) ?? null]));
}

export type BrokerAvailability = "probable" | "non" | "inconnue";

/**
 * Disponibilité probable sur Trade Republic (aucune liste officielle publique : estimation à vérifier dans l'appli).
 * Règle : actions cotées sur une grande bourse américaine (Nasdaq, NYSE, Cboe, Texas) → probable ;
 * hors cote (OTC), sans place de cotation ou absentes du fichier SEC (fonds, sociétés non cotées) → non.
 * Les valeurs déjà suivies (`known`) sont réputées disponibles.
 */
export function tradeRepublicAvailability(ticker: string, exchanges: Record<string, string | null> | null | undefined, known?: Set<string>): BrokerAvailability {
  if (known?.has(ticker)) return "probable";
  if (!exchanges) return "inconnue";
  const ex = exchanges[ticker];
  return ex && /^(nasdaq|nyse|cboe|txse)/i.test(ex) ? "probable" : "non";
}

export interface MarketScanOptions {
  userAgent: string;
  /** Profondeur visée (jours calendaires). */
  lookbackDays?: number;
  /** Durée de conservation des achats (jours). */
  keepDays?: number;
  maxRequests?: number;
  pauseMs?: number;
  /** Montant minimum d'un achat pour être gardé (bruit des micro-achats). */
  minValue?: number;
  /** Cours minimum (0 : les actions sous 1 $ sont gardées, puis filtrées à l'affichage par montant). */
  minPrice?: number;
  now?: Date;
}

export interface IndexEntry { cik: string; accession: string; filedAt: string; path: string }

/** Lignes « Form 4 » de l'index quotidien (form.AAAAMMJJ.idx), une par déclaration (dédoublonnées). */
export function parseDailyIndex(idx: string): IndexEntry[] {
  const out = new Map<string, IndexEntry>();
  for (const line of idx.split("\n")) {
    const m = line.match(/^(\S+)\s+.*?\s(\d{1,10})\s+(\d{8}|\d{4}-\d{2}-\d{2})\s+(edgar\/data\/\S+\.txt)\s*$/);
    if (!m || m[1] !== "4") continue;
    const accession = m[4].split("/").pop()!.replace(/\.txt$/, "");
    const d = m[3].replace(/-/g, "");
    if (!out.has(accession)) out.set(accession, { cik: m[2], accession, filedAt: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, path: m[4] });
  }
  return [...out.values()];
}

/** Symbole boursier exploitable (certaines déclarations portent « NONE » ou « N/A » : société non cotée). */
export const isTradableTicker = (t: string) => /^[A-Z][A-Z0-9]{0,5}(-[A-Z]{1,2})?$/.test(t) && !/^(NONE|NA|N|NULL|TBD)$/.test(t);

export function dailyIndexUrl(date: string): string {
  const [y, m, d] = date.split("-");
  return `https://www.sec.gov/Archives/edgar/daily-index/${y}/QTR${Math.floor((Number(m) - 1) / 3) + 1}/form.${y}${m}${d}.idx`;
}

/** Jours ouvrés (lundi–vendredi) de la veille à `lookbackDays` jours en arrière, du plus récent au plus ancien. */
export function scanDays(now: Date, lookbackDays: number): string[] {
  const out: string[] = [];
  for (let i = 1; i <= lookbackDays; i++) {
    const d = new Date(now.getTime() - i * 864e5);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** Signaux des sociétés ayant au moins un achat retenu dans la fenêtre. */
export function marketSignals(buys: InsiderTx[], asOf: string, windowDays = 30, historyFrom?: string): InsiderSignal[] {
  const by = new Map<string, InsiderTx[]>();
  for (const t of buys) (by.get(t.ticker) ?? by.set(t.ticker, []).get(t.ticker)!).push(t);
  return [...by].map(([tk, list]) => scoreInsiders(tk, list, asOf, windowDays, historyFrom)).filter((s) => isTradableTicker(s.ticker) && isVisibleSignal(s)).sort((a, b) => b.score - a.score || b.buyValue - a.buyValue);
}

export interface MergedInsider {
  transactions: InsiderTx[];
  company?: string;
  /** Historique complet (achats, ventes, un an et plus) : action suivie. Sinon, achats seulement. */
  full: boolean;
  /** Début de l'historique connu (pour la règle « premier achat »). */
  historyFrom?: string;
}

/** Réunit le suivi détaillé des actions suivies et le scan de tout le marché (sans doublon). */
export function mergeInsiders(
  watch: { tickers: Record<string, { transactions: InsiderTx[] }>; generatedAt: string; days: number } | null | undefined,
  market: MarketInsiders | null | undefined,
): Record<string, MergedInsider> {
  const out: Record<string, MergedInsider> = {};
  const watchFrom = watch ? new Date(Date.parse(watch.generatedAt) - watch.days * 864e5).toISOString().slice(0, 10) : undefined;
  for (const [tk, t] of Object.entries(watch?.tickers ?? {})) out[tk] = { transactions: [...t.transactions], company: t.transactions.find((x) => x.company)?.company, full: true, historyFrom: watchFrom };
  const marketFrom = market?.daysDone[0];
  for (const b of market?.buys ?? []) {
    const o = (out[b.ticker] ??= { transactions: [], company: b.company, full: false, historyFrom: marketFrom });
    o.company ??= b.company;
    if (!o.transactions.some((t) => t.accession === b.accession && t.date === b.date && t.shares === b.shares && t.insider === b.insider)) o.transactions.push(b);
  }
  for (const o of Object.values(out)) o.transactions.sort((a, b) => b.date.localeCompare(a.date));
  return out;
}

/** Signaux de toutes les sociétés avec au moins un achat retenu dans la fenêtre, triés par score. */
export function insiderBuySignals(merged: Record<string, MergedInsider>, asOf: string, windowDays = 30): InsiderSignal[] {
  return Object.entries(merged).map(([tk, m]) => scoreInsiders(tk, m.transactions, asOf, windowDays, m.historyFrom))
    .filter((s) => isTradableTicker(s.ticker) && isVisibleSignal(s)).sort((a, b) => b.score - a.score || b.buyValue - a.buyValue);
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lit les déclarations manquantes. Ne lève jamais : en cas d'échec, données précédentes « périmées ». */
export async function scanMarketInsiders(previous: SourceResult<MarketInsiders> | null | undefined, opt: MarketScanOptions): Promise<SourceResult<MarketInsiders>> {
  const now = opt.now ?? new Date();
  const lookback = opt.lookbackDays ?? 90, keep = opt.keepDays ?? 120, pauseMs = opt.pauseMs ?? 125;
  const minValue = opt.minValue ?? 10_000, minPrice = opt.minPrice ?? 0;
  const headers = { "User-Agent": opt.userAgent, Accept: "text/plain, text/xml, */*" };
  let budget = opt.maxRequests ?? 2500;
  const prev = previous?.data;
  const cutoff = new Date(now.getTime() - keep * 864e5).toISOString().slice(0, 10);
  const days = scanDays(now, lookback);
  const done = new Set((prev?.daysDone ?? []).filter((d) => d >= cutoff));
  let partial = prev?.partial && prev.partial.date >= cutoff ? prev.partial : null;
  const buys = (prev?.buys ?? []).filter((t) => t.date >= cutoff);
  const known = new Set(buys.map((t) => `${t.accession}|${t.date}|${t.shares}|${t.insider}`));
  const errors: string[] = [];
  let read = 0;
  const get = async (url: string) => { budget--; try { return await fetchText(url, 20_000, headers); } finally { await pause(pauseMs); } };

  if (!opt.userAgent || !/@/.test(opt.userAgent)) {
    const msg = "SEC_USER_AGENT manquant (nom + e-mail de contact exigés par la SEC)";
    return prev ? { ...previous!, status: "stale", error: msg } : { data: null, source: "SEC EDGAR", fetchedAt: now.toISOString(), status: "error", error: msg };
  }

  for (const day of days) {
    if (done.has(day)) continue;
    if (budget <= 0) break;
    let entries: IndexEntry[];
    try {
      entries = parseDailyIndex(await get(dailyIndexUrl(day)));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Pas d'index : jour férié (ou index pas encore publié pour la veille, réessayé à la prochaine collecte).
      if (/HTTP 404/.test(msg) && (now.getTime() - Date.parse(day)) / 864e5 > 2) done.add(day);
      else if (!/HTTP 404/.test(msg)) errors.push(`${day}: ${msg}`);
      continue;
    }
    const seen = new Set(partial?.date === day ? partial.seen : []);
    let complete = true;
    for (const f of entries) {
      if (seen.has(f.accession)) continue;
      if (budget <= 0) { complete = false; break; }
      try {
        const txs = parseForm4(await get(`https://www.sec.gov/Archives/${f.path}`), { accession: f.accession, filedAt: f.filedAt });
        read++;
        for (const t of txs) {
          const k = `${t.accession}|${t.date}|${t.shares}|${t.insider}`;
          if (!isSignalBuy(t) || !isTradableTicker(t.ticker.replace(".", "-")) || (t.price ?? 0) <= minPrice || (t.valueUsd ?? 0) < minValue || known.has(k)) continue;
          known.add(k);
          buys.push({ ...t, ticker: t.ticker.replace(".", "-") });
        }
        seen.add(f.accession);
      } catch (e) {
        errors.push(`${f.accession}: ${e instanceof Error ? e.message : e}`);
        seen.add(f.accession); // pas de boucle infinie sur une déclaration illisible
      }
    }
    if (complete) { done.add(day); if (partial?.date === day) partial = null; }
    else { partial = { date: day, seen: [...seen] }; break; }
  }

  // Places de cotation (1 requête), pour le filtre « disponible sur Trade Republic ».
  let exchanges = prev?.exchanges;
  try {
    const all = parseExchangeMap(await fetchText("https://www.sec.gov/files/company_tickers_exchange.json", 20_000, { ...headers, Accept: "application/json" }));
    exchanges = Object.fromEntries([...new Set(buys.map((t) => t.ticker))].map((tk) => [tk, all[tk] ?? null]));
  } catch (e) {
    errors.push(`places de cotation : ${e instanceof Error ? e.message : e}`);
  }

  const asOf = now.toISOString().slice(0, 10);
  buys.sort((a, b) => b.date.localeCompare(a.date));
  const missing = days.filter((d) => !done.has(d)).length;
  if (missing) errors.unshift(`${missing} jour(s) restant(s) à lire (suite à la prochaine collecte)`);
  return {
    data: { generatedAt: now.toISOString(), daysDone: [...done].sort(), partial, buys, signals: marketSignals(buys, asOf, 30, [...done].sort()[0]).slice(0, 50), ...(exchanges ? { exchanges } : {}) },
    source: `SEC EDGAR (index quotidien, ${read} déclarations lues)`, fetchedAt: now.toISOString(),
    status: missing ? "fallback" : errors.length ? "fallback" : "ok",
    ...(errors.length ? { error: errors.slice(0, 4).join(" | ") } : {}),
  };
}
