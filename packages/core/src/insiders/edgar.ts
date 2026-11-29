// Récupération des Form 4 sur SEC EDGAR (gratuit, sans clé).
// Règles SEC : un User-Agent avec un nom et un contact réel (sinon blocage), au plus 10 requêtes par seconde.
// Le contact est lu dans la variable d'environnement SEC_USER_AGENT (GitHub Secrets) : jamais dans le dépôt.
// Collecte incrémentale : les déclarations déjà lues (numéros de dépôt) ne sont pas redemandées.
import { fetchText } from "../adapters/http";
import type { SourceResult } from "../types";
import { parseForm4, type InsiderTx } from "./form4";
import { scoreInsiders, type InsiderSignal } from "./score";

export interface InsiderTicker {
  cik: string;
  transactions: InsiderTx[];
  /** Date de la dernière déclaration lue. */
  lastFiling: string | null;
  error?: string;
}
export interface InsidersData {
  generatedAt: string;
  /** Profondeur d'historique conservée (jours), utile pour la règle « premier achat depuis un an ». */
  days: number;
  tickers: Record<string, InsiderTicker>;
  /** Numéros de dépôt déjà lus (cache). */
  seen: string[];
  /** Signaux sur 30 jours au moment de la collecte (pour l'e-mail). */
  signals: InsiderSignal[];
}

export interface InsiderOptions {
  userAgent: string;
  days?: number;
  /** Pause entre deux requêtes (ms) : 125 ms = 8 requêtes/s, sous la limite SEC de 10. */
  pauseMs?: number;
  /** Plafond de nouvelles déclarations lues par action et par collecte (le reste à la collecte suivante). */
  maxNewPerTicker?: number;
  /** Plafond global de requêtes par collecte (premier remplissage étalé sur plusieurs jours). */
  maxRequests?: number;
  now?: Date;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Adresse du fichier XML brut d'un Form 4 (le document principal est souvent servi via une feuille de style « xsl… / »). */
export function form4Url(cik: string, accession: string, primaryDocument: string): string {
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}/${primaryDocument.replace(/^xsl[^/]*\//, "")}`;
}

/** Form 4 récents d'une société (liste « recent » de l'API submissions). */
export function listForm4(submissions: string, since: string): { accession: string; filedAt: string; doc: string }[] {
  const r = JSON.parse(submissions)?.filings?.recent;
  if (!r?.form) return [];
  const out: { accession: string; filedAt: string; doc: string }[] = [];
  for (let i = 0; i < r.form.length; i++) {
    if (r.form[i] === "4" && r.filingDate[i] >= since) out.push({ accession: r.accessionNumber[i], filedAt: r.filingDate[i], doc: r.primaryDocument[i] });
  }
  return out;
}

/** Table symbole → CIK (identifiant SEC). */
export function parseTickerMap(json: string): Record<string, string> {
  const o = JSON.parse(json) as Record<string, { cik_str: number; ticker: string }>;
  return Object.fromEntries(Object.values(o).map((x) => [x.ticker.toUpperCase(), String(x.cik_str).padStart(10, "0")]));
}

/** Collecte les Form 4 des actions américaines `tickers`. Ne lève jamais : en cas d'échec, données précédentes « périmées ». */
export async function collectInsiders(tickers: string[], previous: SourceResult<InsidersData> | null | undefined, opt: InsiderOptions): Promise<SourceResult<InsidersData>> {
  const now = opt.now ?? new Date();
  const days = opt.days ?? 400, pauseMs = opt.pauseMs ?? 125, maxNew = opt.maxNewPerTicker ?? 120;
  const since = new Date(now.getTime() - days * 864e5).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const headers = { "User-Agent": opt.userAgent, Accept: "application/json, text/xml, */*" };
  let budget = opt.maxRequests ?? 1500;
  const get = async (url: string) => {
    if (budget-- <= 0) throw new Error("budget de requêtes atteint (suite à la prochaine collecte)");
    const t = await fetchText(url, 15_000, headers); await pause(pauseMs); return t;
  };
  const prev = previous?.data;
  const seen = new Set(prev?.seen ?? []);
  const out: Record<string, InsiderTicker> = {};
  const errors: string[] = [];
  try {
    if (!opt.userAgent || !/@/.test(opt.userAgent)) throw new Error("SEC_USER_AGENT manquant (nom + e-mail de contact exigés par la SEC)");
    const map = parseTickerMap(await get("https://www.sec.gov/files/company_tickers.json"));
    for (const tk of tickers) {
      const old = prev?.tickers[tk];
      const kept = (old?.transactions ?? []).filter((t) => t.date >= since);
      const cik = map[tk.toUpperCase()];
      if (!cik) { out[tk] = { cik: "", transactions: kept, lastFiling: old?.lastFiling ?? null, error: "symbole inconnu à la SEC" }; continue; }
      try {
        const list = listForm4(await get(`https://data.sec.gov/submissions/CIK${cik}.json`), since).filter((f) => !seen.has(f.accession)).slice(0, maxNew);
        const fresh: InsiderTx[] = [];
        for (const f of list) {
          try {
            fresh.push(...parseForm4(await get(form4Url(cik, f.accession, f.doc)), { accession: f.accession, filedAt: f.filedAt }).map((t) => ({ ...t, ticker: tk })));
            seen.add(f.accession);
          } catch (e) { errors.push(`${tk} ${f.accession}: ${e instanceof Error ? e.message : e}`); }
        }
        const transactions = [...fresh, ...kept].sort((a, b) => b.date.localeCompare(a.date));
        out[tk] = { cik, transactions, lastFiling: [list[0]?.filedAt, old?.lastFiling].filter(Boolean).sort().at(-1) ?? null };
      } catch (e) {
        errors.push(`${tk}: ${e instanceof Error ? e.message : e}`);
        out[tk] = { cik, transactions: kept, lastFiling: old?.lastFiling ?? null, error: e instanceof Error ? e.message : String(e) };
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (prev) return { ...previous!, status: "stale", error: msg };
    return { data: null, source: "SEC EDGAR", fetchedAt: now.toISOString(), status: "error", error: msg };
  }
  const signals = Object.entries(out).map(([tk, t]) => scoreInsiders(tk, t.transactions, today)).sort((a, b) => b.score - a.score);
  const failed = Object.values(out).filter((t) => t.error).length;
  return {
    data: { generatedAt: now.toISOString(), days, tickers: out, seen: [...seen].slice(-30000), signals },
    source: "SEC EDGAR (Form 4)", fetchedAt: now.toISOString(),
    status: failed === tickers.length ? "error" : failed ? "fallback" : "ok",
    ...(errors.length ? { error: errors.slice(0, 5).join(" | ") } : {}),
  };
}
