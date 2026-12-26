// Garde-fou du job quotidien : GitHub Actions travaille en UTC et démarre parfois avec des heures de retard.
// Plusieurs cron sont donc programmés ; la première exécution entre 8h et 21h (Berlin), du lundi au vendredi,
// lance la collecte, les suivantes s'arrêtent ici (règle : packages/core/src/market/schedule.ts).
// FORCE=true (lancement manuel) contourne le garde-fou.
import { readFileSync, existsSync, appendFileSync } from "node:fs";
import { shouldRunDaily } from "@marche-brief/core";

const file = new URL("../data/snapshot.json", import.meta.url);
const last = existsSync(file) ? new Date(JSON.parse(readFileSync(file, "utf8")).generatedAt) : null;
const r = shouldRunDaily(new Date(), last);
const force = process.env.FORCE === "true";
const run = force || r.run;
console.log(`Berlin ${r.today} ${r.hour}h · jour ouvrable : ${r.workday} · déjà fait ce matin : ${r.doneToday} · forcé : ${force} → ${run ? "lancement" : "ignoré"}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
