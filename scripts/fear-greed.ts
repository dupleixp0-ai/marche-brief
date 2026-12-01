// Fear & Greed de CNN relevé toutes les 30 minutes (workflow « Fear & Greed en direct »).
// CNN refuse le relais Cloudflare du bouton « Actualiser », mais accepte GitHub Actions :
// la valeur est publiée sur la branche « live » (sans historique), lue par le navigateur à chaque actualisation.
import { mkdirSync, writeFileSync } from "node:fs";
import { cnnFetcher, withFallback } from "@marche-brief/core";

const r = await withFallback([cnnFetcher()]);
if (r.status !== "ok" || !r.data) {
  console.error(`Fear & Greed indisponible : ${r.error}`);
  process.exit(1);
}
mkdirSync("out-live", { recursive: true });
writeFileSync("out-live/fear-greed.json", JSON.stringify(r));
console.log(`Fear & Greed ${Math.round(r.data.value)} (${r.data.label}) · ${r.fetchedAt}`);
