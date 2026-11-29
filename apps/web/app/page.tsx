import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { Dashboard } from "../components/Dashboard";
import { I18nProvider } from "../lib/i18n";
import type { DashboardData } from "../lib/types";

// Lecture des données au moment du build (export statique).
const root = path.join(process.cwd(), "../..");
function load<T>(rel: string, fallback: T): T {
  const f = path.join(root, rel);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as T) : fallback;
}

export default function Home() {
  const watchlist = load<DashboardData["watchlist"]>("config/watchlist.json", { stocks: [], etfs: [] });
  const universe = load<{ items: { ticker: string; name: string; sector: string; type: string }[] }>("config/universe.json", { items: [] }).items.filter((i) => i.type === "stock");
  const stocks = [...universe, ...watchlist.stocks];
  const data: DashboardData = {
    backtest: load("data/backtest.json", null),
    timing: load("data/timing.json", null),
    watchlist,
    sectorOf: Object.fromEntries(stocks.map((i) => [i.ticker, i.sector ?? ""])),
    nameOf: Object.fromEntries(stocks.map((i) => [i.ticker, i.name ?? i.ticker])),
    events: load<{ events: DashboardData["events"] }>("config/events.json", { events: [] }).events,
  };
  return <I18nProvider><Dashboard data={data} /></I18nProvider>;
}
