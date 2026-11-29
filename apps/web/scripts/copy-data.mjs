// Copie data/snapshot.json, backtest.json et track-record.json dans public/data (servis par le site), minifiés.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
const out = new URL("../public/data/", import.meta.url);
mkdirSync(out, { recursive: true });
for (const f of ["snapshot.json", "backtest.json", "track-record.json", "insiders-backtest.json"]) {
  const src = new URL(`../../../data/${f}`, import.meta.url);
  if (existsSync(src)) writeFileSync(new URL(f, out), JSON.stringify(JSON.parse(readFileSync(src, "utf8"))));
}
// Initiés (tout le marché) : sans l'état de reprise du scan.
const mk = new URL("../../../data/insiders-market.json", import.meta.url);
if (existsSync(mk)) {
  const r = JSON.parse(readFileSync(mk, "utf8"));
  if (r.data) delete r.data.partial;
  writeFileSync(new URL("insiders-market.json", out), JSON.stringify(r));
}
// Initiés : sans le cache des numéros de dépôt (inutile au site).
const ins = new URL("../../../data/insiders.json", import.meta.url);
if (existsSync(ins)) {
  const r = JSON.parse(readFileSync(ins, "utf8"));
  if (r.data) delete r.data.seen;
  writeFileSync(new URL("insiders.json", out), JSON.stringify(r));
}
