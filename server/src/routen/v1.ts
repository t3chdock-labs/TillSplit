/**
 * API für Fremd-Apps (z. B. ein Fahrtenbuch), nur lesend (Beleg-Import: belegImport.ts). Anmeldung ausschließlich per
 * „Authorization: Bearer ts_…“ (siehe apiTokens.ts); die Rechte des Tokens stehen in req.nutzer.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { actualEingerichtet, apiBuchungen, apiKategorien } from "../actual.js";
import { httpFehler, zugriff } from "../auth.js";
import { sql } from "../db.js";
import { sha256 } from "../sicherheit.js";

const VERSION: string = (() => {
  try {
    const datei = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../package.json");
    return JSON.parse(fs.readFileSync(datei, "utf8")).version ?? "";
  } catch {
    return "";
  }
})();

const datumOk = (d: unknown) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : null);
const heute = () => new Date().toISOString().slice(0, 10);

/** je Token begrenzen (nicht je IP – mehrere Geräte hinter einem Anschluss) */
const begrenzt = {
  config: {
    rateLimit: { max: 120, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => sha256(String(req.headers.authorization ?? req.ip)) },
  },
};

/** Kraftstoffart aus dem Positionsnamen raten */
export function kraftstoffRaten(name: string): "diesel" | "super" | "e10" | "lpg" | null {
  const n = name.toLowerCase();
  if (/diesel/.test(n)) return "diesel";
  if (/\blpg\b|autogas/.test(n)) return "lpg";
  if (/e\s?10\b/.test(n)) return "e10";
  if (/super|benzin|\be\s?5\b|v-power|ultimate|excellium|\b9[58]\b/.test(n)) return "super";
  return null;
}

/** Uhrzeit vom Bon auf HH:MM bringen (oder null) */
const uhrzeitNormal = (u: string | null) => {
  const m = u ? /^(\d{1,2})[:.](\d{2})/.exec(u.trim()) : null;
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
};

export async function v1Routen(app: FastifyInstance) {
  app.get("/api/v1/info", begrenzt, async (req) => {
    // auch mit einem Import-Zugang erreichbar (Verbindung testen)
    const h = zugriff(req);
    const n = req.nutzer!;
    const [haushalt] = await sql<{ name: string }[]>`select name from haushalte where id = ${h}`;
    const rechte: string[] = (["bons_sehen", "finanzen_sehen"] as const).filter((r) => n.rechte?.[r]);
    if (n.apiArt === "import") rechte.push("belege_importieren");
    return {
      version: VERSION,
      haushalt: haushalt?.name ?? "",
      benutzer: n.name,
      rechte,
      actual: rechte.includes("finanzen_sehen") ? await actualEingerichtet(h) : false,
    };
  });

  // Tankpositionen: Liter, Betrag und Preis je Liter, z. B. für ein Fahrtenbuch
  app.get<{ Querystring: { seit?: string; bis?: string } }>("/api/v1/kraftstoff", begrenzt, async (req) => {
    const h = zugriff(req, "bons_sehen");
    const seit = datumOk(req.query.seit);
    if (!seit) throw httpFehler(400, "Parameter seit=JJJJ-MM-TT fehlt oder ist ungültig");
    const bis = req.query.bis ? datumOk(req.query.bis) : heute();
    if (!bis) throw httpFehler(400, "Parameter bis=JJJJ-MM-TT ist ungültig");
    const zeilen = await sql<{
      bon_id: number; position_id: number; datum: string; uhrzeit: string | null; haendler: string | null; filiale: string | null;
      name: string; menge: string; betrag_cent: number; status: string;
    }[]>`
      select b.id as bon_id, p.id as position_id, to_char(b.datum, 'YYYY-MM-DD') as datum, b.uhrzeit, hd.name as haendler, b.filiale,
             coalesce(nullif(p.name, ''), p.text_roh) as name, p.menge, p.betrag_cent, b.status
        from positionen p
        join bons b on b.id = p.bon_id
        left join haendler hd on hd.id = b.haendler_id
        left join gruppen u on u.id = p.gruppe_id
       where b.haushalt_id = ${h}
         and b.status in ('erkannt', 'geprueft', 'wartet', 'gebucht')
         and b.dublette_von is null and not b.erstattung
         and b.datum >= ${seit} and b.datum <= ${bis}
         and p.betrag_cent > 0 and p.menge > 0
         -- Menge in Litern: Einheit l/ltr/liter, ohne Einheit eine plausible Tankmenge
         and (lower(coalesce(p.einheit, '')) in ('l', 'lt', 'ltr', 'liter')
              or (coalesce(p.einheit, '') = '' and p.menge between 1 and 250))
         -- Untergruppe „Tanken“ oder Kraftstoff im Namen
         and (lower(coalesce(u.name, '')) in ('tanken', 'fuel')
              or coalesce(nullif(p.name, ''), p.text_roh) ~* '(diesel|super|benzin|kraftstoff|autogas|\\mlpg\\M|\\me ?10\\M|\\me ?5\\M|v-power|ultimate|excellium)')
         and coalesce(nullif(p.name, ''), p.text_roh) !~* '(adblue|wasch|wäsche|scheiben)'
         -- Preis je Liter zwischen 0,30 und 5,00 €
         and p.betrag_cent / p.menge between 30 and 500
       order by b.datum, b.uhrzeit nulls first, b.id, p.id
       limit 5000`;
    return zeilen.map((z) => {
      const liter = Number(z.menge);
      return {
        bon_id: z.bon_id,
        position_id: z.position_id,
        datum: z.datum,
        uhrzeit: uhrzeitNormal(z.uhrzeit),
        haendler: z.haendler,
        filiale: z.filiale,
        name: z.name,
        kraftstoff: kraftstoffRaten(z.name),
        liter: Math.round(liter * 1000) / 1000,
        betrag_cent: z.betrag_cent,
        preis_pro_liter: Math.round((z.betrag_cent / liter / 100) * 1000) / 1000,
        status: z.status,
      };
    });
  });

  const actualPruefen = async (req: FastifyRequest) => {
    const h = zugriff(req, "finanzen_sehen");
    if (!(await actualEingerichtet(h))) throw httpFehler(409, "Actual ist nicht eingerichtet");
    return h;
  };
  const actualFehler = (e: Error & { statusCode?: number }) => {
    if (e.statusCode) throw e;
    console.warn("API v1 – Actual:", e.message);
    throw httpFehler(502, "Actual ist gerade nicht erreichbar");
  };

  app.get("/api/v1/actual/kategorien", begrenzt, async (req) => {
    const h = await actualPruefen(req);
    return apiKategorien(h).catch(actualFehler);
  });

  app.get<{ Querystring: { kategorien?: string; seit?: string; bis?: string } }>("/api/v1/actual/buchungen", begrenzt, async (req) => {
    const h = await actualPruefen(req);
    const kategorien = [...new Set(String(req.query.kategorien ?? "").split(",").map((k) => k.trim()).filter((k) => /^[A-Za-z0-9-]{1,64}$/.test(k)))];
    if (!kategorien.length) throw httpFehler(400, "Parameter kategorien=<id>,<id> fehlt");
    if (kategorien.length > 100) throw httpFehler(400, "Höchstens 100 Kategorien je Abfrage");
    const seit = datumOk(req.query.seit);
    if (!seit) throw httpFehler(400, "Parameter seit=JJJJ-MM-TT fehlt oder ist ungültig");
    const bis = req.query.bis ? datumOk(req.query.bis) : heute();
    if (!bis || bis < seit) throw httpFehler(400, "Parameter bis=JJJJ-MM-TT ist ungültig");
    if ((Date.parse(bis) - Date.parse(seit)) / 86_400_000 > 400) throw httpFehler(400, "Höchstens 400 Tage je Abfrage");
    return apiBuchungen(h, kategorien, seit, bis).catch(actualFehler);
  });
}
