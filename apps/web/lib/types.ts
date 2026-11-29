import type { BacktestSummary, TimingStudy } from "@marche-brief/core";

export interface WatchItem {
  ticker: string; name?: string; sector?: string;
  /** ETF : nom complet, ISIN, émetteur, indice suivi, place de cotation. */
  fullName?: string; isin?: string; issuer?: string; index?: string; exchange?: string;
  /** ETF : secteurs d'actions américaines dont les signaux d'initiés le concernent (« * » = tous). */
  insiderSectors?: string[];
}
export interface Watchlist { stocks: WatchItem[]; etfs: WatchItem[]; }
export interface EventItem { date: string; title: string; source?: string; }
export interface DashboardData {
  backtest: BacktestSummary | null;
  /** Étude « moment d'entrée » sur 10 ans (npm run timing). */
  timing: TimingStudy | null;
  watchlist: Watchlist;
  events: EventItem[];
  /** Secteur de chaque action (watchlist + univers), pour la lecture « ETF » des initiés. */
  sectorOf: Record<string, string>;
  /** Nom de chaque action (watchlist + univers). */
  nameOf: Record<string, string>;
}
