// Lecture des déclarations d'initiés américaines (SEC, Form 4, format XML « ownershipDocument »).
// Analyse volontairement simple (pas de dépendance XML) : la structure du Form 4 est fixe et documentée par la SEC.

/** Une transaction d'initié (une ligne par transaction déclarée). */
export interface InsiderTx {
  ticker: string;
  insider: string;
  /** Rôle lisible : « CEO », « CFO », « Directeur », « Actionnaire 10 % »… */
  role: string;
  /** Rang du rôle pour le score : 3 = CEO/CFO/président, 2 = autre dirigeant, 1 = administrateur, 0 = autre. */
  rank: number;
  date: string;
  /** Code SEC : P = achat sur le marché, S = vente, A = attribution, M = exercice d'options, F = retenue fiscale… */
  code: string;
  shares: number;
  price: number | null;
  valueUsd: number | null;
  /** Transaction faite dans un plan 10b5-1 (programmée à l'avance : sans valeur de signal). */
  plan10b51: boolean;
  /** Numéro de dépôt SEC (lien vers la déclaration). */
  accession: string;
  filedAt: string;
  /** Nom de la société (émetteur). */
  company?: string;
}

const tag = (xml: string, name: string): string | null => {
  const m = xml.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? m[1] : null;
};
const all = (xml: string, name: string): string[] => [...xml.matchAll(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]);
/** Valeur d'un champ, avec ou sans sous-balise <value>. */
const val = (xml: string | null, name: string): string | null => {
  if (!xml) return null;
  const inner = tag(xml, name);
  if (inner == null) return null;
  const v = tag(inner, "value");
  return decode((v ?? inner).trim());
};
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
const flag = (xml: string | null, name: string) => { const v = val(xml, name); return v === "1" || v?.toLowerCase() === "true"; };

/** Rôle lisible et rang à partir du titre et des cases cochées (CEO/CFO/président > autre dirigeant > administrateur). */
export function roleFrom(title: string, isOfficer: boolean, isDirector: boolean, isTenPct: boolean): { role: string; rank: number } {
  const t = title.trim().toLowerCase();
  if (isOfficer || t) {
    if (/\b(ceo|chief executive|cfo|chief financial|president|chair(man|woman|person)?)\b/.test(t)) {
      const role = /chief executive|\bceo\b/.test(t) ? "CEO" : /chief financial|\bcfo\b/.test(t) ? "CFO" : /chair/.test(t) ? "Président du conseil" : "Président";
      return { role, rank: 3 };
    }
    return { role: title.trim() || "Dirigeant", rank: 2 };
  }
  if (isDirector) return { role: "Administrateur", rank: 1 };
  if (isTenPct) return { role: "Actionnaire 10 %", rank: 0 };
  return { role: "Autre", rank: 0 };
}

/** Rôle d'un déclarant d'après le bloc <reportingOwnerRelationship> du Form 4. */
export function insiderRole(rel: string | null): { role: string; rank: number } {
  return roleFrom(val(rel, "officerTitle") ?? "", flag(rel, "isOfficer"), flag(rel, "isDirector"), flag(rel, "isTenPercentOwner"));
}

/** Transforme un Form 4 XML en transactions (actions ordinaires seulement, tableau « non dérivés »). */
export function parseForm4(xml: string, meta: { accession: string; filedAt: string }): InsiderTx[] {
  const ticker = (val(xml, "issuerTradingSymbol") ?? "").toUpperCase();
  const company = val(xml, "issuerName") ?? undefined;
  const owners = all(xml, "reportingOwner");
  const names = owners.map((o) => val(o, "rptOwnerName") ?? "Inconnu");
  // Plusieurs déclarants possibles : on retient le meilleur rôle (le plus informatif).
  const roles = owners.map((o) => insiderRole(tag(o, "reportingOwnerRelationship")));
  const best = roles.reduce((a, b) => (b.rank > a.rank ? b : a), { role: "Autre", rank: -1 });
  const docPlan = flag(xml, "aff10b5One");
  const notes = Object.fromEntries([...xml.matchAll(/<footnote\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/footnote>/g)].map((m) => [m[1], m[2]]));
  const table = tag(xml, "nonDerivativeTable") ?? "";
  return all(table, "nonDerivativeTransaction").flatMap((tx) => {
    const code = val(tag(tx, "transactionCoding"), "transactionCode") ?? "";
    const shares = Number(val(tx, "transactionShares"));
    const priceRaw = Number(val(tx, "transactionPricePerShare"));
    const price = Number.isFinite(priceRaw) && priceRaw > 0 ? priceRaw : null;
    if (!code || !Number.isFinite(shares) || shares <= 0) return [];
    const refs = [...tx.matchAll(/<footnoteId\s+id="([^"]+)"/g)].map((m) => m[1]);
    const plan = docPlan || refs.some((r) => /10b5-1/i.test(notes[r] ?? ""));
    return [{
      ticker, insider: names.join(", "), role: best.role, rank: Math.max(0, best.rank),
      date: val(tx, "transactionDate")?.slice(0, 10) ?? meta.filedAt, code, shares, price,
      valueUsd: price != null ? Math.round(shares * price) : null, plan10b51: plan,
      accession: meta.accession, filedAt: meta.filedAt, ...(company ? { company } : {}),
    }];
  });
}
