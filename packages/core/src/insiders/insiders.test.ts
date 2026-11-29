import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { parseForm4, insiderRole, type InsiderTx } from "./form4";
import { scoreInsiders, isSignalBuy, fmtUsd, insiderMonthly, insiderSectorSignal, isPennyStock, isVisibleSignal } from "./score";
import { form4Url, listForm4, parseTickerMap, collectInsiders } from "./edgar";
import { parseDailyIndex, dailyIndexUrl, scanDays, scanMarketInsiders, mergeInsiders, insiderBuySignals, marketSignals, isTradableTicker, parseExchangeMap, tradeRepublicAvailability } from "./market";

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const meta = { accession: "0000000001-26-000001", filedAt: "2026-11-22" };

describe("Form 4", () => {
  it("lit un achat du CEO, ignore la retenue fiscale comme signal", () => {
    const tx = parseForm4(fx("form4-buy.xml"), meta);
    expect(tx).toHaveLength(2);
    expect(tx[0]).toMatchObject({ ticker: "EXMP", insider: "DOE JANE", role: "CEO", rank: 3, code: "P", shares: 10000, price: 50.25, valueUsd: 502500, plan10b51: false, date: "2026-11-20" });
    expect(isSignalBuy(tx[0])).toBe(true);
    expect(isSignalBuy(tx[1])).toBe(false); // code F
  });
  it("repère un plan 10b5-1 via la note de bas de page", () => {
    const [t] = parseForm4(fx("form4-sale-plan.xml"), meta);
    expect(t).toMatchObject({ code: "S", plan10b51: true, role: "Administrateur", rank: 1 });
  });
  it("rôles", () => {
    expect(insiderRole("<isOfficer>1</isOfficer><officerTitle>Chief Financial Officer</officerTitle>")).toEqual({ role: "CFO", rank: 3 });
    expect(insiderRole("<isOfficer>1</isOfficer><officerTitle>EVP, Sales</officerTitle>")).toEqual({ role: "EVP, Sales", rank: 2 });
    expect(insiderRole("<isTenPercentOwner>1</isTenPercentOwner>")).toEqual({ role: "Actionnaire 10 %", rank: 0 });
  });
});

const tx = (o: Partial<InsiderTx>): InsiderTx => ({ ticker: "EXMP", insider: "A", role: "Administrateur", rank: 1, date: "2026-11-20", code: "P", shares: 100, price: 100, valueUsd: 10_000, plan10b51: false, accession: "x", filedAt: "2026-11-21", ...o });

describe("score initiés", () => {
  it("aucun achat → 0, raison explicite", () => {
    const s = scoreInsiders("EXMP", [], "2026-11-28");
    expect(s.score).toBe(0);
    expect(s.reason).toContain("aucun achat");
  });
  it("achat groupé de 3 initiés dont le CEO, gros montant → fort", () => {
    const s = scoreInsiders("EXMP", [
      tx({ insider: "CEO X", role: "CEO", rank: 3, valueUsd: 2_000_000 }),
      tx({ insider: "B", valueUsd: 500_000 }), tx({ insider: "C", valueUsd: 300_000 }),
    ], "2026-11-28");
    expect(s.level).toBe("fort");
    expect(s.buyers).toBe(3);
    expect(s.reason).toContain("3 initiés");
    expect(s.reason).toContain("premier achat");
  });
  it("le montant compte sur une échelle logarithmique", () => {
    const small = scoreInsiders("EXMP", [tx({ valueUsd: 20_000 })], "2026-11-28").score;
    const big = scoreInsiders("EXMP", [tx({ valueUsd: 5_000_000 })], "2026-11-28").score;
    expect(big).toBeGreaterThan(small + 30);
  });
  it("exclut attributions, exercices, retenues fiscales et plans 10b5-1", () => {
    const s = scoreInsiders("EXMP", [tx({ code: "A" }), tx({ code: "M" }), tx({ code: "F" }), tx({ plan10b51: true, valueUsd: 9e6 })], "2026-11-28");
    expect(s.score).toBe(0);
    expect(s.buys).toHaveLength(0);
  });
  it("pas de regard vers le futur : une déclaration publiée après la date est ignorée", () => {
    expect(scoreInsiders("EXMP", [tx({ filedAt: "2026-11-30", valueUsd: 5e6 })], "2026-11-28").score).toBe(0);
  });
  it("hors fenêtre → ignoré ; un achat dans l'année d'avant retire le bonus « premier achat »", () => {
    expect(scoreInsiders("EXMP", [tx({ date: "2026-09-01", filedAt: "2026-09-02" })], "2026-11-28").buys).toHaveLength(0);
    const again = scoreInsiders("EXMP", [tx({}), tx({ date: "2026-06-01", filedAt: "2026-06-02" })], "2026-11-28");
    expect(again.reason).not.toContain("premier achat");
  });
  it("les ventes hors plan retirent peu de points", () => {
    const base = scoreInsiders("EXMP", [tx({ valueUsd: 1e6 })], "2026-11-28").score;
    const withSale = scoreInsiders("EXMP", [tx({ valueUsd: 1e6 }), tx({ insider: "Z", code: "S", valueUsd: 1e8 })], "2026-11-28").score;
    expect(base - withSale).toBeLessThanOrEqual(10);
    expect(base - withSale).toBeGreaterThan(0);
  });
  it("montants lisibles", () => {
    expect(fmtUsd(2_400_000)).toBe("2,4 M$");
    expect(fmtUsd(52_000)).toBe("52 k$");
  });
});

describe("EDGAR", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("adresse du XML brut (sans la feuille de style)", () => {
    expect(form4Url("0001045810", "0001045810-26-000123", "xslF345X05/wk-form4_1.xml")).toBe("https://www.sec.gov/Archives/edgar/data/1045810/000104581026000123/wk-form4_1.xml");
  });
  it("liste des Form 4 récents et table des symboles", () => {
    const sub = JSON.stringify({ filings: { recent: { form: ["4", "10-K", "4", "4"], filingDate: ["2026-11-22", "2026-11-01", "2026-10-01", "2025-01-01"], accessionNumber: ["a", "b", "c", "d"], primaryDocument: ["x.xml", "k.htm", "y.xml", "z.xml"] } } });
    expect(listForm4(sub, "2026-01-01").map((f) => f.accession)).toEqual(["a", "c"]);
    expect(parseTickerMap(JSON.stringify({ 0: { cik_str: 1045810, ticker: "NVDA" } }))).toEqual({ NVDA: "0001045810" });
  });
  it("collecte : User-Agent exigé, incrémental, sans planter", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      expect((init?.headers as Record<string, string>)["User-Agent"]).toBe("Test test@example.org");
      if (url.endsWith("company_tickers.json")) return new Response(JSON.stringify({ 0: { cik_str: 1, ticker: "EXMP" } }));
      if (url.includes("submissions")) return new Response(JSON.stringify({ filings: { recent: { form: ["4", "4"], filingDate: ["2026-11-22", "2026-11-19"], accessionNumber: ["0000000001-26-000001", "0000000001-26-000002"], primaryDocument: ["xslF345X05/a.xml", "b.xml"] } } }));
      if (url.endsWith("/a.xml")) return new Response(fx("form4-buy.xml"));
      if (url.endsWith("/b.xml")) return new Response(fx("form4-sale-plan.xml"));
      return new Response("non", { status: 404 });
    }));
    const now = new Date("2026-11-28T08:00:00Z");
    const r = await collectInsiders(["EXMP"], null, { userAgent: "Test test@example.org", pauseMs: 0, now });
    expect(r.status).toBe("ok");
    expect(r.data!.tickers.EXMP.transactions).toHaveLength(3);
    expect(r.data!.signals[0]).toMatchObject({ ticker: "EXMP", buyers: 1 });
    expect(r.data!.signals[0].score).toBeGreaterThan(30);
    // Deuxième passage : rien de nouveau à télécharger.
    calls.length = 0;
    const r2 = await collectInsiders(["EXMP"], r, { userAgent: "Test test@example.org", pauseMs: 0, now });
    expect(calls.filter((c) => c.endsWith(".xml"))).toHaveLength(0);
    expect(r2.data!.tickers.EXMP.transactions).toHaveLength(3);
    // Budget de requêtes : la collecte s'arrête proprement et garde ce qu'elle a.
    const r4 = await collectInsiders(["EXMP"], null, { userAgent: "Test test@example.org", pauseMs: 0, now, maxRequests: 3 });
    expect(r4.data!.tickers.EXMP.transactions.length).toBeGreaterThan(0);
    expect(r4.error).toContain("budget");
    // Sans contact : erreur claire, pas d'exception.
    const r3 = await collectInsiders(["EXMP"], null, { userAgent: "", pauseMs: 0, now });
    expect(r3.status).toBe("error");
    expect(r3.error).toContain("SEC_USER_AGENT");
  });
  it("agrégats : mois et secteurs", () => {
    const tx = (d: string, code: string, v: number, plan = false) => ({ ticker: "X", insider: "A", role: "CEO", rank: 3, date: d, code, shares: 1, price: v, valueUsd: v, plan10b51: plan, accession: d, filedAt: d });
    const m = insiderMonthly([tx("2026-11-03", "P", 100), tx("2026-10-05", "S", 50), tx("2026-10-06", "S", 70, true), tx("2025-01-01", "P", 9)], "2026-11-28", 3);
    expect(m).toEqual([{ month: "2026-09", buy: 0, sell: 0 }, { month: "2026-10", buy: 0, sell: 50 }, { month: "2026-11", buy: 100, sell: 0 }]);
    const sig = (ticker: string, score: number, buys = 1) => ({ ticker, score, level: score >= 60 ? "fort" as const : score >= 30 ? "moyen" as const : "faible" as const, reason: "", windowDays: 30, buyers: buys, buyValue: score * 1000, sellValue: 0, lastBuy: null, buys: Array(buys).fill(tx("2026-11-03", "P", 1)) });
    const sectorOf = { A: "Semi", B: "Semi", C: "Cyber", D: "Semi" };
    const r = insiderSectorSignal([sig("A", 90), sig("B", 30), sig("C", 70), sig("D", 0, 0)], sectorOf, ["Semi"]);
    expect(r).toMatchObject({ stocks: 3, withBuys: 2, strong: 1, score: 40, level: "moyen", top: ["A", "B"] });
    expect(insiderSectorSignal([sig("A", 90)], sectorOf, ["*"]).stocks).toBe(1);
    expect(insiderSectorSignal([sig("A", 90)], sectorOf, []).score).toBe(0);
  });
  it("scan du marché : index quotidien, achats seulement, rattrapage par budget", async () => {
    const idx = fx("form.20261125.idx");
    const entries = parseDailyIndex(idx);
    expect(entries.map((e) => e.accession)).toEqual(["0000000001-26-000001", "0000000001-26-000002"]);
    expect(entries[0]).toMatchObject({ filedAt: "2026-11-25", path: "edgar/data/1/0000000001-26-000001.txt" });
    expect(dailyIndexUrl("2026-11-25")).toBe("https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/form.20261125.idx");
    expect(scanDays(new Date("2026-11-30T08:00:00Z"), 4)).toEqual(["2026-11-27", "2026-11-26"]);
    // Soumission complète (.txt) : le XML est inclus dans l'enveloppe SGML.
    const wrap = (xml: string) => `<SEC-DOCUMENT>\n<TYPE>4\n<XML>\n${xml}\n</XML>\n</SEC-DOCUMENT>`;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("company_tickers_exchange.json")) return new Response(JSON.stringify({ fields: ["cik", "name", "ticker", "exchange"], data: [[1, "Exemple Corp", "EXMP", "Nasdaq"]] }));
      if (url.endsWith("form.20261125.idx")) return new Response(idx);
      if (url.includes("daily-index")) return new Response("", { status: 404 });
      if (url.endsWith("000001.txt")) return new Response(wrap(fx("form4-buy.xml")));
      if (url.endsWith("000002.txt")) return new Response(wrap(fx("form4-sale-plan.xml")));
      return new Response("non", { status: 404 });
    }));
    const now = new Date("2026-11-30T08:00:00Z");
    const opt = { userAgent: "Test test@example.org", pauseMs: 0, now, lookbackDays: 6 };
    // Budget de 3 : index du 27 (404), du 26 (404), du 25, puis arrêt au milieu du 25.
    const r1 = await scanMarketInsiders(null, { ...opt, maxRequests: 3 });
    expect(r1.data!.partial).toMatchObject({ date: "2026-11-25", seen: [] });
    expect(r1.status).toBe("fallback");
    const r2 = await scanMarketInsiders(r1, { ...opt, maxRequests: 10 });
    expect(r2.data!.daysDone).toContain("2026-11-25");
    expect(r2.data!.partial).toBeNull();
    expect(r2.data!.buys).toHaveLength(1); // l'achat P du CEO ; la vente sous plan et la retenue fiscale sont ignorées
    expect(r2.data!.buys[0]).toMatchObject({ ticker: "EXMP", code: "P", company: "EXEMPLE CORP" });
    expect(r2.data!.signals[0]).toMatchObject({ ticker: "EXMP", buyers: 1 });
    expect(r2.data!.exchanges).toEqual({ EXMP: "Nasdaq" });
    // Relance : rien de nouveau, pas de doublon.
    const r3 = await scanMarketInsiders(r2, { ...opt, maxRequests: 10 });
    expect(r3.data!.buys).toHaveLength(1);
    // Fusion avec le suivi détaillé : pas de doublon, historique complet prioritaire.
    const merged = mergeInsiders({ generatedAt: now.toISOString(), days: 400, tickers: { EXMP: { transactions: r2.data!.buys } } }, r2.data!);
    expect(merged.EXMP.transactions).toHaveLength(1);
    expect(merged.EXMP.full).toBe(true);
    const onlyMarket = mergeInsiders(null, r2.data!);
    expect(onlyMarket.EXMP).toMatchObject({ full: false, company: "EXEMPLE CORP" });
    const sig = insiderBuySignals(onlyMarket, "2026-11-30");
    expect(sig).toHaveLength(1);
    // Historique trop court : pas de bonus « premier achat » invérifiable.
    expect(sig[0].reason).not.toContain("premier achat");
  });
  it("disponibilité probable sur Trade Republic (place de cotation SEC)", () => {
    const ex = parseExchangeMap(JSON.stringify({ fields: ["cik", "name", "ticker", "exchange"], data: [[1, "A", "AAA", "Nasdaq"], [2, "B", "BBB", "NYSE"], [3, "C", "CCC", "OTC"], [4, "D", "DDD", null], [5, "E", "BRK.B", "NYSE"], [6, "F", "SUN", "TXSE"]] }));
    expect(ex["BRK-B"]).toBe("NYSE");
    expect(tradeRepublicAvailability("AAA", ex)).toBe("probable");
    expect(tradeRepublicAvailability("BBB", ex)).toBe("probable");
    expect(tradeRepublicAvailability("SUN", ex)).toBe("probable"); // Bourse du Texas (souvent double cotation)
    expect(tradeRepublicAvailability("CCC", ex)).toBe("non"); // hors cote
    expect(tradeRepublicAvailability("DDD", ex)).toBe("non"); // aucune place de cotation
    expect(tradeRepublicAvailability("PBLSX", ex)).toBe("non"); // fonds absent du fichier
    expect(tradeRepublicAvailability("ZZZ", undefined)).toBe("inconnue");
    expect(tradeRepublicAvailability("ZZZ", undefined, new Set(["ZZZ"]))).toBe("probable"); // valeur suivie
  });
  it("actions sous 1 $ : affichées seulement si l'achat est conséquent", () => {
    const tx = (ticker: string, shares: number, price: number) => ({ ticker, insider: "A", role: "CEO", rank: 3, date: "2026-11-20", code: "P", shares, price, valueUsd: shares * price, plan10b51: false, accession: ticker, filedAt: "2026-11-20" });
    const sig = marketSignals([tx("PNY", 50_000, 0.5), tx("BIG", 400_000, 0.5), tx("NRM", 1_000, 20)], "2026-11-28");
    expect(sig.map((s) => s.ticker).sort()).toEqual(["BIG", "NRM"]); // PNY : 25 k$ sous 1 $ → masqué
    expect(isPennyStock(sig.find((s) => s.ticker === "BIG")!)).toBe(true);
    expect(isVisibleSignal(sig.find((s) => s.ticker === "NRM")!)).toBe(true);
  });
  it("symboles : sociétés non cotées exclues", () => {
    expect(["NVDA", "BRK-B", "X", "HBIA-PK"].every(isTradableTicker)).toBe(true);
    expect(["NONE", "N-A.", "PORT-U1", "", "123"].some(isTradableTicker)).toBe(false);
  });
});
