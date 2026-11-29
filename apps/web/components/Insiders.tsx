"use client";
// Menu « Initiés » : achats de dirigeants américains (SEC, Form 4), score par action, lecture par ETF.
// Les calculs (score, agrégats) viennent de packages/core ; ce composant ne fait qu'afficher.
import { Fragment, useEffect, useMemo, useState } from "react";
import { insiderMonthly, insiderSectorSignal, insiderBuySignals, isPennyStock, mergeInsiders, tradeRepublicAvailability, fmtUsd, isSignalBuy, type InsiderLevel, type InsiderSignal, type InsidersData, type MarketInsiders, type MergedInsider, type SourceResult } from "@marche-brief/core";
import type { WatchItem } from "../lib/types";
import { StatusDot } from "./Badges";
import { fmtDateTime, fmtRatio } from "../lib/format";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

type File<T> = SourceResult<T> | null;
export interface InsidersBundle {
  watch: File<InsidersData>;
  market: File<MarketInsiders>;
  merged: Record<string, MergedInsider>;
  /** Date de référence des scores (la plus récente des deux collectes). */
  asOf: string;
  updatedAt: string | null;
}
let cache: Promise<InsidersBundle> | null = null;
const get = <T,>(f: string): Promise<File<T>> => fetch(`${BASE}/data/${f}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
/** Lecture unique des données d'initiés (partagée par le badge de l'accueil et le menu). */
export function useInsiders(): InsidersBundle | undefined {
  const [d, setD] = useState<InsidersBundle | undefined>(undefined);
  useEffect(() => {
    cache ??= Promise.all([get<InsidersData>("insiders.json"), get<MarketInsiders>("insiders-market.json")]).then(([watch, market]) => {
      const dates = [watch?.data?.generatedAt, market?.data?.generatedAt].filter((x): x is string => !!x).sort();
      return { watch, market, merged: mergeInsiders(watch?.data, market?.data), asOf: (dates.at(-1) ?? new Date().toISOString()).slice(0, 10), updatedAt: dates.at(-1) ?? null };
    });
    cache.then(setD);
  }, []);
  return d;
}

const LEVEL_CLS: Record<InsiderLevel, string> = {
  fort: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300",
  moyen: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  faible: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
};
export function LevelBadge({ level, score }: { level: InsiderLevel; score?: number }) {
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${LEVEL_CLS[level]}`}>{score != null && <span className="tabular-nums">{score}</span>}{level}</span>;
}

const frDate = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}` : "—");
const CODE: Record<string, string> = { P: "Achat", S: "Vente", A: "Attribution", M: "Exercice d'options", F: "Retenue fiscale", G: "Don" };

/** Petit graphique : achats (vert, vers le haut) et ventes hors plan (rouge, vers le bas) par mois. */
function MonthlyBars({ data }: { data: { month: string; buy: number; sell: number }[] }) {
  const max = Math.max(1, ...data.map((m) => Math.max(m.buy, m.sell)));
  const W = 12, G = 4, H = 36;
  const h = (v: number) => (v > 0 ? Math.max(2, (Math.sqrt(v) / Math.sqrt(max)) * H) : 0);
  return (
    <div>
      <svg viewBox={`0 0 ${data.length * (W + G)} ${H * 2 + 2}`} className="h-20 w-full max-w-sm" role="img" aria-label="Achats et ventes par mois">
        {data.map((m, i) => (
          <g key={m.month}>
            <title>{`${m.month} : achats ${fmtUsd(m.buy)}, ventes ${fmtUsd(m.sell)}`}</title>
            <rect x={i * (W + G)} y={H - h(m.buy)} width={W} height={h(m.buy)} rx={2} className="fill-green-500" />
            <rect x={i * (W + G)} y={H + 2} width={W} height={h(m.sell)} rx={2} className="fill-red-400" />
          </g>
        ))}
        <line x1={0} x2={data.length * (W + G)} y1={H + 1} y2={H + 1} className="stroke-slate-300 dark:stroke-slate-700" strokeWidth={1} />
      </svg>
      <p className="text-[10px] text-slate-500">12 mois · <span className="text-green-600">achats</span> en haut, <span className="text-red-500">ventes hors plan</span> en bas · {data[0]?.month} → {data.at(-1)?.month}</p>
    </div>
  );
}

function Detail({ b, ticker, signal }: { b: InsidersBundle; ticker: string; signal: InsiderSignal }) {
  const t = b.merged[ticker];
  const w = b.watch?.data?.tickers[ticker];
  const asOf = b.asOf;
  const since = new Date(Date.parse(asOf) - 365 * 864e5).toISOString().slice(0, 10);
  const rows = t.transactions.filter((x) => x.date >= since && (x.code === "P" || x.code === "S")).slice(0, 25);
  return (
    <div className="space-y-3 bg-slate-50 p-3 text-xs dark:bg-slate-800/40">
      <p className="text-sm">{signal.reason}</p>
      <MonthlyBars data={insiderMonthly(t.transactions, asOf)} />
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full tabular-nums">
            <thead className="text-slate-500"><tr><th className="text-left">Date</th><th className="text-left">Initié</th><th className="text-left">Type</th><th className="text-right">Montant</th></tr></thead>
            <tbody>
              {rows.map((x, i) => (
                <tr key={`${x.accession}-${i}`} className={`border-b border-slate-200 dark:border-slate-700 ${x.plan10b51 ? "text-slate-400" : ""}`}>
                  <td className="py-1 pr-2">{frDate(x.date)}</td>
                  <td className="pr-2"><span className="block max-w-[11rem] truncate">{x.insider}</span><span className="text-[10px] text-slate-500">{x.role}</span></td>
                  <td className={`pr-2 ${isSignalBuy(x) ? "font-semibold text-green-600" : x.code === "S" && !x.plan10b51 ? "text-red-600" : ""}`}>{CODE[x.code] ?? x.code}{x.plan10b51 && " (plan 10b5-1, ignoré)"}</td>
                  <td className="text-right">{x.valueUsd != null ? fmtUsd(x.valueUsd) : "—"}{x.price != null && <span className="block text-[10px] text-slate-500">{x.shares.toLocaleString("fr-FR")} × {x.price.toLocaleString("fr-FR")} $</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-slate-500">Aucun achat ni vente sur le marché depuis un an (attributions et exercices d&apos;options ignorés).</p>}
      <p className="text-[10px] text-slate-500">
        Source : SEC EDGAR, Form 4{w?.lastFiling ? ` · dernière déclaration lue le ${frDate(w.lastFiling)}` : ""} · <a className="text-blue-600" href={`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(w?.cik || ticker)}&type=4`} target="_blank" rel="noreferrer">voir sur EDGAR</a>
        {!t.full && <span> · scan du marché : achats seulement (ventes non suivies pour cette société)</span>}
        {w?.error && <span className="text-amber-600"> · {w.error}</span>}
      </p>
    </div>
  );
}

interface BtGroup { name: string; all: Record<string, { n: number; avg: number; median: number; hit: number }>; half1: Record<string, { avg: number }>; half2: Record<string, { avg: number }> }
interface BtFile { generatedAt: string; events: number; tickers: number; from: string; to: string; groups: BtGroup[] }

function Backtest() {
  const [bt, setBt] = useState<BtFile | null | undefined>(undefined);
  useEffect(() => { fetch(`${BASE}/data/insiders-backtest.json`).then((r) => (r.ok ? r.json() : null)).then(setBt).catch(() => setBt(null)); }, []);
  if (bt === undefined) return null;
  if (!bt) return <p className="text-sm text-slate-500">Backtest pas encore lancé : tant que l&apos;effet n&apos;est pas mesuré, ce score reste à part et n&apos;entre pas dans la recommandation Acheter / Attendre / Vendre.</p>;
  return (
    <div className="text-xs">
      <p className="mb-2 text-sm">Écart moyen avec le S&amp;P 500 après chaque achat d&apos;initié ({bt.events} signaux, {bt.tickers} actions, {bt.from} → {bt.to}).</p>
      <div className="overflow-x-auto">
        <table className="w-full tabular-nums">
          <thead className="text-slate-500"><tr><th className="text-left">Groupe</th><th className="text-right">n</th><th className="text-right">1 mois</th><th className="text-right">3 mois</th><th className="text-right">Gagnants</th><th className="text-right">6 mois</th></tr></thead>
          <tbody>
            {bt.groups.map((g) => (
              <tr key={g.name} className="border-b border-slate-100 dark:border-slate-800">
                <td className="py-1">{g.name}<span className="block text-[10px] text-slate-500">1re / 2e moitié : {fmtRatio(g.half1["63"]?.avg ?? 0)} / {fmtRatio(g.half2["63"]?.avg ?? 0)}</span></td>
                <td className="text-right">{g.all["63"].n}</td>
                <td className="text-right">{fmtRatio(g.all["21"].avg)}</td>
                <td className={`text-right font-semibold ${g.all["63"].avg > 0 ? "text-green-600" : "text-red-600"}`}>{fmtRatio(g.all["63"].avg)}</td>
                <td className="text-right">{Math.round(g.all["63"].hit * 100)} %</td>
                <td className="text-right">{fmtRatio(g.all["126"].avg)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[10px] text-slate-500">Entrée le lendemain de la publication (seules les déclarations déjà connues comptent) · calculé le {fmtDateTime(bt.generatedAt)}</p>
    </div>
  );
}

const btn = (on: boolean) => `rounded-full px-3 py-1 text-xs font-semibold ${on ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"}`;

export function InsidersView({ etfs, watchStocks, sectorOf, nameOf, panel }: { etfs: WatchItem[]; watchStocks: WatchItem[]; sectorOf: Record<string, string>; nameOf: Record<string, string>; panel: string }) {
  const file = useInsiders();
  const [win, setWin] = useState(30);
  const [level, setLevel] = useState<"all" | "medium" | "strong">("all");
  const [scope, setScope] = useState<"watch" | "all">("all");
  const [broker, setBroker] = useState<"all" | "tr">("all");
  const [open, setOpen] = useState<string | null>(null);
  const d = file && Object.keys(file.merged).length ? file : null;
  const watch = useMemo(() => new Set(watchStocks.map((s) => s.ticker)), [watchStocks]);
  // Seulement les sociétés où des initiés ont acheté sur la période.
  const signals = useMemo(() => (d ? insiderBuySignals(d.merged, d.asOf, win) : []), [d, win]);
  const exchanges = d?.market?.data?.exchanges;
  const tr = (tk: string) => tradeRepublicAvailability(tk, exchanges, watch);
  const base = signals.filter((s) => (scope === "all" || watch.has(s.ticker)) && (broker === "all" || tr(s.ticker) === "probable"));
  const rows = base.filter((s) => (level === "all" || (level === "strong" ? s.level === "fort" : s.level !== "faible")));

  if (file === undefined) return <div className="h-40 animate-pulse rounded-2xl bg-slate-200 dark:bg-slate-800" />;
  if (!d) return (
    <section className={panel}>
      <p className="text-sm">Pas encore de données d&apos;initiés.</p>
      {(file?.market?.error || file?.watch?.error) && <p className="mt-1 text-xs text-amber-600">{file?.market?.error || file?.watch?.error}</p>}
      <p className="mt-2 text-xs text-slate-500">La collecte (SEC EDGAR) tourne avec le job du matin. Elle exige un contact déclaré à la SEC (secret SEC_USER_AGENT).</p>
    </section>
  );

  return (
    <div className="space-y-4">
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-500">Mis à jour le {d.updatedAt ? fmtDateTime(d.updatedAt) : "—"} {d.market && <StatusDot status={d.market.status} />} · SEC EDGAR (Form 4) · tout le marché américain{d.market?.data ? ` · ${d.market.data.daysDone.length} jour${d.market.data.daysDone.length > 1 ? "s" : ""} lu${d.market.data.daysDone.length > 1 ? "s" : ""}` : ""}</p>
        </div>
        <p className="mt-2 text-xs">Seuls les <b>achats sur le marché</b> comptent (attributions, exercices d&apos;options, retenues fiscales et plans programmés 10b5-1 sont exclus). Les déclarations arrivent jusqu&apos;à 2 jours ouvrés après l&apos;achat. Signal d&apos;information, jamais utilisé seul.</p>
        {d.market?.error && <p className="mt-1 text-[11px] text-amber-600">{d.market.error}</p>}
        {broker === "tr" && <p className="mt-2 text-[11px] text-slate-500">{exchanges ? "Trade Republic : actions cotées au Nasdaq, au NYSE, au Cboe ou à la Bourse du Texas (place déclarée à la SEC). Hors cote, fonds et sociétés non cotées exclus. Estimation sans liste officielle : vérifie dans l'appli." : "Places de cotation pas encore collectées (prochaine collecte du matin) : seules tes actions suivies sont affichées."}</p>}
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
          <div className="flex items-center gap-1"><span className="mr-1 text-[11px] text-slate-500">Période</span>{[7, 30, 90].map((w) => <button key={w} className={btn(win === w)} onClick={() => setWin(w)}>{w} j</button>)}</div>
          <div className="flex items-center gap-1"><span className="mr-1 text-[11px] text-slate-500">Niveau</span>
            {([["all", "Tous"], ["medium", "Moyen +"], ["strong", "Fort"]] as const).map(([k, l]) => <button key={k} className={btn(level === k)} onClick={() => setLevel(k)}>{l}</button>)}
          </div>
          <div className="flex items-center gap-1"><span className="mr-1 text-[11px] text-slate-500">Actions</span>
            {([["all", "Toutes"], ["watch", "Mes actions"]] as const).map(([k, l]) => <button key={k} className={btn(scope === k)} onClick={() => setScope(k)}>{l}</button>)}
          </div>
          <div className="flex items-center gap-1"><span className="mr-1 text-[11px] text-slate-500">Courtier</span>
            {([["all", "Tous"], ["tr", "Trade Republic"]] as const).map(([k, l]) => <button key={k} className={btn(broker === k)} onClick={() => setBroker(k)}>{l}</button>)}
          </div>
        </div>
      </section>

      <section className={panel}>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Achats d&apos;initiés — par score</h2>
        {rows.length ? (
          <div className="-mx-4 overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead className="text-[11px] text-slate-500"><tr><th className="px-4 text-left font-medium">Action</th><th className="text-left font-medium">Score</th><th className="text-right font-medium">Dernier achat</th><th className="text-right font-medium">Initiés</th><th className="px-4 text-right font-medium">Montant</th></tr></thead>
              <tbody>
                {rows.map((s) => (
                  <Fragment key={s.ticker}>
                    <tr onClick={() => setOpen(open === s.ticker ? null : s.ticker)} aria-expanded={open === s.ticker}
                      className="cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50">
                      <td className="px-4 py-2"><span className="font-semibold">{s.ticker}</span>{isPennyStock(s) && <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" title="Action cotée sous 1 $ : très spéculative">&lt; 1 $</span>}{exchanges && tr(s.ticker) === "non" && <span className="ml-1 rounded bg-slate-100 px-1 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-400" title="Hors cote ou non coté : probablement absent de Trade Republic">hors TR</span>}{watch.has(s.ticker) && <span className="ml-1 rounded bg-blue-100 px-1 text-[10px] text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">suivie</span>}<span className="block max-w-[10rem] truncate text-[10px] text-slate-500">{[nameOf[s.ticker] !== s.ticker && nameOf[s.ticker] || d.merged[s.ticker]?.company, sectorOf[s.ticker]].filter(Boolean).join(" · ")}</span></td>
                      <td><LevelBadge level={s.level} score={s.score} /></td>
                      <td className="text-right text-xs">{frDate(s.lastBuy)}</td>
                      <td className="text-right text-xs">{s.buyers || "—"}</td>
                      <td className="px-4 text-right text-xs">{s.buyValue ? fmtUsd(s.buyValue) : "—"}</td>
                    </tr>
                    {open === s.ticker && <tr><td colSpan={5}><Detail b={d} ticker={s.ticker} signal={s} /></td></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-slate-500">Aucun achat d&apos;initié sur la période pour ces filtres.</p>}
        <p className="mt-2 text-[10px] text-slate-500">Score 0–100 : montant acheté (échelle log), achat groupé (3 initiés ou plus), rôle (CEO/CFO &gt; dirigeant &gt; administrateur), premier achat depuis un an ; les ventes retirent peu. Fort ≥ 60, moyen ≥ 30. Actions sous 1 $ (« &lt; 1 $ ») : affichées seulement à partir de 100 k$ achetés, car très spéculatives. Toucher une ligne pour le détail.</p>
      </section>

      <section className={panel}>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Mes ETF — lecture par secteur</h2>
        <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {etfs.map((e) => {
            const sec = e.insiderSectors ?? [];
            if (!sec.length) return (
              <li key={e.ticker} className="py-2"><span className="font-medium">{e.name ?? e.ticker}</span><span className="block text-[11px] text-slate-500">Non couvert : pas d&apos;actions américaines suivies dans ce thème.</span></li>
            );
            const r = insiderSectorSignal(base, sectorOf, sec);
            return (
              <li key={e.ticker} className="flex items-center justify-between gap-2 py-2">
                <span className="min-w-0"><span className="block truncate font-medium">{e.name ?? e.ticker}</span>
                  <span className="text-[11px] text-slate-500">{sec.includes("*") ? "toutes les actions" : sec.join(", ")} · {r.withBuys} société{r.withBuys > 1 ? "s" : ""} avec achats · {r.buyValue ? fmtUsd(r.buyValue) : "0 $"}{r.top.length ? ` · ${r.top.join(", ")}` : ""}</span>
                </span>
                <LevelBadge level={r.level} score={r.score} />
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-[10px] text-slate-500">Moyenne des 3 meilleurs scores des sociétés américaines du secteur avec achats ({scope === "all" ? "toutes" : "suivies"}, {win} jours). Un ETF contient bien plus de valeurs : simple indice d&apos;intérêt des dirigeants pour le thème.</p>
      </section>

      <section className={panel}>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Fiabilité du signal</h2>
        <Backtest />
      </section>
    </div>
  );
}

/** Badge de l'accueil : « Initiés (N signaux forts) ». */
export function InsidersBadge({ onClick }: { onClick: () => void }) {
  const file = useInsiders();
  if (!file || !Object.keys(file.merged).length) return null;
  const strong = insiderBuySignals(file.merged, file.asOf).filter((s) => s.level === "fort").length;
  return (
    <button onClick={onClick} className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${strong ? "border-green-300 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-900/30 dark:text-green-300" : "border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"}`}>
      Initiés ({strong} signa{strong > 1 ? "ux" : "l"} fort{strong > 1 ? "s" : ""}) →
    </button>
  );
}
