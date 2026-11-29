// Score « Signaux d'initiés » (0–100) par action, avec la raison (qui, combien, quand).
// Seuls les achats sur le marché (code P, hors plan 10b5-1) comptent ; les ventes ne retirent que peu de points.
// Version 1, à calibrer par le backtest (scripts/insiders-backtest.ts) : tant que l'effet n'est pas prouvé,
// ce score est affiché à part et n'entre pas dans la recommandation Acheter / Attendre / Vendre.
import type { InsiderTx } from "./form4";

export const INSIDER_RULES = {
  /** Fenêtre d'analyse par défaut (jours). */
  windowDays: 30,
  /** Montant : 10 k$ → 0 point, 10 M$ → 50 points (échelle logarithmique). */
  amountMin: 1e4, amountMax: 1e7, amountPts: 50,
  /** Initiés distincts : 2 → +10, 3 ou plus → +25 (achat groupé). */
  cluster2: 10, cluster3: 25,
  /** Rôle du meilleur acheteur : CEO/CFO/président +15, autre dirigeant +8, administrateur +5. */
  role: [0, 5, 8, 15] as number[],
  /** Premier achat depuis au moins 1 an pour cet initié : +10. */
  firstBuy: 10, firstBuyDays: 365,
  /** Ventes hors plan 10b5-1 : jusqu'à −10 points. */
  salesMax: 10,
  /** Niveaux. */
  strong: 60, medium: 30,
  /** Actions à moins de 1 $ : affichées seulement si les achats de la fenêtre atteignent 100 k$. */
  pennyPrice: 1, pennyMinValue: 100_000,
};

export type InsiderLevel = "fort" | "moyen" | "faible";

export interface InsiderSignal {
  ticker: string;
  score: number;
  level: InsiderLevel;
  reason: string;
  windowDays: number;
  buyers: number;
  buyValue: number;
  sellValue: number;
  lastBuy: string | null;
  /** Achats retenus (codes P hors 10b5-1) dans la fenêtre, du plus récent au plus ancien. */
  buys: InsiderTx[];
}

const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 864e5;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export function fmtUsd(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(1).replace(".", ",")} Md$`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1).replace(".", ",")} M$`;
  if (v >= 1e3) return `${Math.round(v / 1e3)} k$`;
  return `${Math.round(v)} $`;
}
const shortName = (n: string) => n.split(",")[0].trim().split(/\s+/).map((w) => w[0] + w.slice(1).toLowerCase()).join(" ");
const frDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

/** Achat qui compte : achat sur le marché, hors plan programmé. */
export const isSignalBuy = (t: InsiderTx) => t.code === "P" && !t.plan10b51;

/** Score d'une action à la date `asOf`, à partir de toutes ses transactions connues (historique compris). */
/**
 * `historyFrom` : début de l'historique connu. S'il couvre moins d'un an avant la fenêtre,
 * la règle « premier achat depuis un an » n'est pas vérifiable et ne donne aucun point.
 */
export function scoreInsiders(ticker: string, txs: InsiderTx[], asOf: string, windowDays = INSIDER_RULES.windowDays, historyFrom?: string): InsiderSignal {
  const R = INSIDER_RULES;
  // Seules les déclarations déjà publiées à la date du signal (pas de regard vers le futur).
  const known = txs.filter((t) => t.filedAt <= asOf);
  const inWin = known.filter((t) => { const d = daysBetween(t.date, asOf); return d >= 0 && d <= windowDays; });
  const buys = inWin.filter(isSignalBuy).sort((a, b) => b.date.localeCompare(a.date));
  const sells = inWin.filter((t) => t.code === "S" && !t.plan10b51);
  const buyValue = buys.reduce((s, t) => s + (t.valueUsd ?? 0), 0);
  const sellValue = sells.reduce((s, t) => s + (t.valueUsd ?? 0), 0);
  const buyers = [...new Set(buys.map((t) => t.insider))];

  let score = 0;
  const parts: string[] = [];
  if (buys.length) {
    score += buyValue > 0 ? clamp(((Math.log10(buyValue) - Math.log10(R.amountMin)) / (Math.log10(R.amountMax) - Math.log10(R.amountMin))) * R.amountPts, 0, R.amountPts) : 0;
    score += buyers.length >= 3 ? R.cluster3 : buyers.length === 2 ? R.cluster2 : 0;
    const top = buys.reduce((a, b) => (b.rank > a.rank || (b.rank === a.rank && (b.valueUsd ?? 0) > (a.valueUsd ?? 0)) ? b : a));
    score += R.role[top.rank] ?? 0;
    // Premier achat depuis au moins un an : aucun achat de cet initié dans l'année précédant la fenêtre.
    const checkable = !historyFrom || daysBetween(historyFrom, asOf) >= windowDays + R.firstBuyDays;
    const first = checkable && buyers.some((who) => !known.some((t) => {
      if (t.insider !== who || !isSignalBuy(t)) return false;
      const age = daysBetween(t.date, asOf);
      return age > windowDays && age <= windowDays + R.firstBuyDays;
    }));
    if (first) score += R.firstBuy;
    const who = buyers.length > 1 ? `${buyers.length} initiés ont acheté` : `${shortName(top.insider)} (${top.role}) a acheté`;
    parts.push(`${who} pour ${fmtUsd(buyValue)} en ${windowDays} jours`);
    if (buyers.length > 1) parts.push(`dont ${shortName(top.insider)} (${top.role}) le ${frDate(top.date)}`);
    else parts.push(`dernier achat le ${frDate(top.date)}`);
    if (first) parts.push("premier achat depuis plus d'un an");
  }
  if (sellValue > 0) {
    score -= clamp(Math.log10(Math.max(sellValue, 1)) - 4, 0, R.salesMax);
    if (!buys.length) parts.push(`aucun achat ; ventes hors plan programmé : ${fmtUsd(sellValue)}`);
  }
  if (!buys.length && !sellValue) parts.push(`aucun achat d'initié sur le marché en ${windowDays} jours`);
  score = Math.round(clamp(score, 0, 100));
  return {
    ticker, score, level: score >= R.strong ? "fort" : score >= R.medium ? "moyen" : "faible",
    reason: parts.join(", ") + ".", windowDays, buyers: buyers.length, buyValue, sellValue, lastBuy: buys[0]?.date ?? null, buys,
  };
}

/** Montants achetés (P hors plan) et vendus (S hors plan) par mois, sur `months` mois jusqu'à `asOf` (petit graphique). */
export function insiderMonthly(txs: InsiderTx[], asOf: string, months = 12): { month: string; buy: number; sell: number }[] {
  const end = new Date(`${asOf.slice(0, 7)}-01T00:00:00Z`);
  const out = Array.from({ length: months }, (_, i) => {
    const d = new Date(end); d.setUTCMonth(d.getUTCMonth() - (months - 1 - i));
    return { month: d.toISOString().slice(0, 7), buy: 0, sell: 0 };
  });
  const idx = new Map(out.map((m, i) => [m.month, i]));
  for (const t of txs) {
    const i = idx.get(t.date.slice(0, 7));
    if (i == null || t.filedAt > asOf || t.plan10b51) continue;
    if (t.code === "P") out[i].buy += t.valueUsd ?? 0;
    else if (t.code === "S") out[i].sell += t.valueUsd ?? 0;
  }
  return out;
}

export interface InsiderSectorSignal {
  sectors: string[];
  /** Actions analysées dans ces secteurs. */
  stocks: number;
  /** Actions avec au moins un achat d'initié retenu. */
  withBuys: number;
  strong: number;
  buyValue: number;
  /** Moyenne des 3 meilleurs scores du secteur (0 si aucune action). */
  score: number;
  level: InsiderLevel;
  top: string[];
}

/** Lecture « ETF » : signaux agrégés des actions américaines d'un ou plusieurs secteurs (« * » = tous). */
export function insiderSectorSignal(signals: InsiderSignal[], sectorOf: Record<string, string>, sectors: string[]): InsiderSectorSignal {
  const all = sectors.includes("*");
  const list = signals.filter((s) => all || sectors.includes(sectorOf[s.ticker] ?? "")).sort((a, b) => b.score - a.score);
  const best = list.slice(0, 3);
  const score = best.length ? Math.round(best.reduce((s, x) => s + x.score, 0) / best.length) : 0;
  return {
    sectors, stocks: list.length, withBuys: list.filter((s) => s.buys.length).length, strong: list.filter((s) => s.level === "fort").length,
    buyValue: list.reduce((s, x) => s + x.buyValue, 0), score,
    level: score >= INSIDER_RULES.strong ? "fort" : score >= INSIDER_RULES.medium ? "moyen" : "faible",
    top: best.filter((s) => s.score > 0).map((s) => s.ticker),
  };
}

/** Action cotée sous 1 $ au dernier achat (très spéculative). */
export const isPennyStock = (s: InsiderSignal) => (s.buys[0]?.price ?? Infinity) < INSIDER_RULES.pennyPrice;

/** Un signal est affiché s'il contient un achat ; sous 1 $, seulement si le montant acheté est conséquent. */
export const isVisibleSignal = (s: InsiderSignal) => s.buys.length > 0 && (!isPennyStock(s) || s.buyValue >= INSIDER_RULES.pennyMinValue);
