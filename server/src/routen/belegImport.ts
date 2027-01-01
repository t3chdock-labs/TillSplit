/**
 * Belege aus einer Fremd-App übernehmen (z. B. Browser-Erweiterung für Amazon-Rechnungen).
 * Nur mit einem Zugang der Art „import“; dieser kann hochladen, aber keine Belege lesen.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { NUR_TILLSPLIT } from "../actual.js";
import { httpFehler, zugriff } from "../auth.js";
import { bonAnlegen, type Bereich } from "../belegAnlegen.js";
import { bonsHochgeladen } from "../benachrichtigungen.js";
import { dateiartErkennen, sha256 } from "../dateien.js";
import { sql } from "../db.js";
import { sha256 as textHash } from "../sicherheit.js";

const FELDER = ["quelle", "bestellnummer", "bestelldatum", "verkaeufer", "bestellung_cent", "bereich", "beleg_kennung", "ohne_actual"];

type ImportAngaben = {
  quelle: string; bestellnummer: string; bestelldatum: string | null; verkaeufer: string | null;
  bestellungCent: number | null; bereich: Bereich; kennung: string | null; ohneActual: boolean;
};
type ImportErgebnis = { ergebnis: "neu" | "vorhanden"; id: number | null; geloescht: boolean };

/** Echtes Kalenderdatum (Date.parse allein nimmt auch den 31. Februar an) */
const datumGueltig = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;

export function angabenPruefen(f: Record<string, string>): ImportAngaben {
  const wert = (name: string, max: number) => (f[name] ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) || null;
  const quelle = f.quelle ?? "";
  if (!/^[a-z0-9.-]{2,40}$/.test(quelle)) throw httpFehler(400, "Feld quelle fehlt oder ist ungültig");
  const bestellnummer = f.bestellnummer ?? "";
  if (!/^[A-Za-z0-9-]{3,60}$/.test(bestellnummer)) throw httpFehler(400, "Feld bestellnummer fehlt oder ist ungültig");
  const bestelldatum = wert("bestelldatum", 10);
  if (bestelldatum && !datumGueltig(bestelldatum)) throw httpFehler(400, "Feld bestelldatum ist ungültig (JJJJ-MM-TT)");
  const cent = wert("bestellung_cent", 12);
  if (cent && !/^-?\d{1,9}$/.test(cent)) throw httpFehler(400, "Feld bestellung_cent ist ungültig");
  const bereich = f.bereich || "privat";
  if (bereich !== "privat" && bereich !== "gewerbe") throw httpFehler(400, "Feld bereich muss privat oder gewerbe sein");
  return {
    quelle, bestellnummer, bestelldatum, bereich,
    verkaeufer: wert("verkaeufer", 200),
    bestellungCent: cent ? Number(cent) : null,
    kennung: wert("beleg_kennung", 200),
    ohneActual: f.ohne_actual === "true",
  };
}

async function importieren(h: number, benutzerId: number, a: ImportAngaben, pdf: Buffer, dateiname: string | undefined): Promise<ImportErgebnis> {
  const hash = sha256(pdf);
  const [bekannt] = await sql<{ bon_id: number | null }[]>`
    select bon_id from beleg_importe
     where haushalt_id = ${h} and quelle = ${a.quelle} and bestellnummer = ${a.bestellnummer}
       and (datei_sha256 = ${hash} or (${a.kennung}::text is not null and beleg_kennung = ${a.kennung}))
     order by (datei_sha256 = ${hash}) desc limit 1`;
  if (bekannt) return { ergebnis: "vorhanden", id: bekannt.bon_id, geloescht: bekannt.bon_id == null };

  // dieselbe Datei kann schon von Hand hochgeladen sein – dann nur merken, der Bon bleibt unverändert
  const bon = await bonAnlegen(h, benutzerId, pdf, dateiname, {
    bereich: a.bereich, bestellnummer: a.bestellnummer, ...(a.ohneActual ? { konto: NUR_TILLSPLIT } : {}),
  });
  await sql`
    insert into beleg_importe (haushalt_id, quelle, bestellnummer, datei_sha256, beleg_kennung, verkaeufer, bestelldatum, bestellung_cent, bon_id)
    values (${h}, ${a.quelle}, ${a.bestellnummer}, ${hash}, ${a.kennung}, ${a.verkaeufer}, ${a.bestelldatum}, ${a.bestellungCent}, ${bon.id})`;
  if (!bon.doppelt) void bonsHochgeladen(h, benutzerId, [bon.id]);
  return { ergebnis: bon.doppelt ? "vorhanden" : "neu", id: bon.id, geloescht: false };
}

// Ein Import nach dem anderen: zwei gleichzeitige Uploads desselben Belegs dürfen nichts doppelt anlegen
let schlange: Promise<unknown> = Promise.resolve();
function nacheinander<T>(fn: () => Promise<T>): Promise<T> {
  const lauf = schlange.then(fn, fn);
  schlange = lauf.catch(() => {});
  return lauf;
}

export async function belegImportRouten(app: FastifyInstance) {
  // Angaben als Formularfelder, dazu genau eine PDF-Datei (Reihenfolge egal)
  app.post(
    "/api/v1/belege",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => textHash(String(req.headers.authorization ?? req.ip)) } } },
    async (req, antwort) => {
      const h = zugriff(req);
      if (!req.isMultipart()) throw httpFehler(400, "Keine Datei erhalten");
      const felder: Record<string, string> = {};
      let datei: { puffer: Buffer; name: string | undefined } | null = null;
      for await (const teil of req.parts()) {
        if (teil.type === "field") {
          if (FELDER.includes(teil.fieldname)) felder[teil.fieldname] = String(teil.value ?? "");
          continue;
        }
        const puffer = await teil.toBuffer();
        if (datei) throw httpFehler(400, "Bitte genau eine Datei je Anfrage senden");
        datei = { puffer, name: teil.filename };
      }
      if (!datei) throw httpFehler(400, "Keine Datei erhalten");
      if (dateiartErkennen(datei.puffer) !== "pdf") throw httpFehler(415, "Nur PDF-Dateien");
      const angaben = angabenPruefen(felder);
      const { puffer, name } = datei;
      const ergebnis = await nacheinander(() => importieren(h, req.nutzer!.id, angaben, puffer, name));
      return antwort.code(ergebnis.ergebnis === "neu" ? 201 : 200).send(ergebnis);
    },
  );
}
