/** Beleg-Import gegen einen echten Server mit Wegwerf-Datenbank. Alle Belege sind erfunden. */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, test } from "node:test";
import { testserverStarten } from "./testserver.ts";

let umgebung: Awaited<ReturnType<typeof testserverStarten>>;
let sql: typeof umgebung.sql, basis: string, cookie: string, mitSitzung: typeof umgebung.mitSitzung;
let importToken: string, leseToken: string;
const hash = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const pdf = (inhalt: string) => Buffer.from(`%PDF-1.4\n% ${inhalt}\n%%EOF\n`);

async function hochladen(datei: Buffer | null, felder: Record<string, string> = {}, token: string | null = importToken, dateiZuerst = false) {
  const f = new FormData();
  const anhaengen = () => datei && f.append("datei", new Blob([new Uint8Array(datei)], { type: "application/pdf" }), "rechnung.pdf");
  if (dateiZuerst) anhaengen();
  for (const [k, v] of Object.entries({ quelle: "amazon.de", bestellnummer: "000-0000001-0000001", ...felder })) f.append(k, v);
  if (!dateiZuerst) anhaengen();
  const a = await fetch(`${basis}/api/v1/belege`, { method: "POST", body: f, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: a.status, daten: (await a.json()) as { ergebnis?: string; id?: number; geloescht?: boolean; fehler?: string } };
}
const anzahlBons = async () => (await sql<{ n: number }[]>`select count(*)::int as n from bons`)[0].n;

before(async () => {
  umgebung = await testserverStarten();
  ({ sql, basis, cookie, mitSitzung } = umgebung);
  importToken = await umgebung.token("import");
  leseToken = await umgebung.token("lesen");
}, { timeout: 90_000 });
after(() => umgebung?.stoppen());

test("neuer Beleg: Angaben gespeichert, PDF unverändert abgelegt", async () => {
  const datei = pdf("Rechnung A");
  const a = await hochladen(datei, { bestelldatum: "2026-11-03", verkaeufer: "Muster Handel", bestellung_cent: "1999", bereich: "gewerbe", ohne_actual: "true" });
  assert.equal(a.status, 201, a.daten.fehler);
  assert.equal(a.daten.ergebnis, "neu");
  const [bon] = await sql`select bereich, bestellnummer, actual_konto_id, konto_quelle, datei_sha256 from bons where id = ${a.daten.id!}`;
  assert.deepEqual({ ...bon }, { bereich: "gewerbe", bestellnummer: "000-0000001-0000001", actual_konto_id: "nur-tillsplit", konto_quelle: "hand", datei_sha256: hash(datei) });
  const [imp] = await sql`select verkaeufer, to_char(bestelldatum, 'YYYY-MM-DD') as datum, bestellung_cent from beleg_importe where bon_id = ${a.daten.id!}`;
  assert.deepEqual({ ...imp }, { verkaeufer: "Muster Handel", datum: "2026-11-03", bestellung_cent: 1999 });
  const geladen = await mitSitzung(`/api/bons/${a.daten.id}/datei`);
  assert.equal(hash(Buffer.from(await geladen.arrayBuffer())), hash(datei));
});

test("zweiter Lauf legt nichts doppelt an", async () => {
  const vorher = await anzahlBons();
  const a = await hochladen(pdf("Rechnung A"));
  assert.equal(a.status, 200);
  assert.equal(a.daten.ergebnis, "vorhanden");
  assert.equal(await anzahlBons(), vorher);
});

test("gleichzeitige Uploads desselben Belegs ergeben einen Bon", async () => {
  const vorher = await anzahlBons();
  const alle = await Promise.all(Array.from({ length: 5 }, () => hochladen(pdf("Rechnung parallel"), { bestellnummer: "000-0000002-0000002" })));
  assert.deepEqual(alle.map((a) => a.daten.ergebnis).sort(), ["neu", "vorhanden", "vorhanden", "vorhanden", "vorhanden"]);
  assert.equal(await anzahlBons(), vorher + 1);
});

test("mehrere Rechnungen und eine Gutschrift derselben Bestellung sind eigene Bons", async () => {
  const nr = { bestellnummer: "000-0000003-0000003" };
  for (const d of ["Teil 1", "Teil 2", "Gutschrift"]) assert.equal((await hochladen(pdf(d), nr)).daten.ergebnis, "neu");
});

test("neu erzeugtes PDF mit gleicher Kennung gilt als vorhanden", async () => {
  const f = { bestellnummer: "000-0000004-0000004", beleg_kennung: "dok-1" };
  assert.equal((await hochladen(pdf("Fassung 1"), f)).daten.ergebnis, "neu");
  assert.equal((await hochladen(pdf("Fassung 2"), f)).daten.ergebnis, "vorhanden");
});

test("gelöschter Beleg kommt nicht wieder", async () => {
  const f = { bestellnummer: "000-0000005-0000005" };
  const neu = await hochladen(pdf("wird gelöscht"), f);
  assert.equal((await mitSitzung(`/api/bons/${neu.daten.id}`, "DELETE")).status, 200);
  const nochmal = await hochladen(pdf("wird gelöscht"), f);
  assert.deepEqual(nochmal.daten, { ergebnis: "vorhanden", id: null, geloescht: true });
});

test("von Hand hochgeladener Beleg wird erkannt und nicht verändert", async () => {
  const datei = pdf("von Hand");
  const f = new FormData();
  f.append("dateien", new Blob([new Uint8Array(datei)]), "hand.pdf");
  const [hand] = (await (await fetch(`${basis}/api/bons`, { method: "POST", headers: { cookie }, body: f })).json()) as { id: number }[];
  const a = await hochladen(datei, { bestellnummer: "000-0000006-0000006", bereich: "gewerbe" });
  assert.deepEqual(a.daten, { ergebnis: "vorhanden", id: hand.id, geloescht: false });
  assert.equal((await sql`select bereich from bons where id = ${hand.id}`)[0].bereich, "privat");
});

test("ungültige Anfragen werden abgelehnt", async () => {
  const vorher = await anzahlBons();
  assert.equal((await hochladen(Buffer.from("<html>Anmelden</html>"))).status, 415);
  assert.equal((await hochladen(null)).status, 400);
  assert.equal((await hochladen(pdf("x"), { bestellnummer: "" })).status, 400);
  assert.equal((await hochladen(pdf("x"), { quelle: "../x" })).status, 400);
  assert.equal((await hochladen(pdf("x"), { bestelldatum: "2026-02-31" })).status, 400);
  assert.equal((await hochladen(pdf("x"), { bereich: "beides" })).status, 400);
  assert.equal(await anzahlBons(), vorher);
});

test("Felder dürfen auch nach der Datei kommen", async () => {
  const a = await hochladen(pdf("Datei zuerst"), { bestellnummer: "000-0000007-0000007", bereich: "gewerbe" }, importToken, true);
  assert.equal(a.daten.ergebnis, "neu");
  assert.equal((await sql`select bereich from bons where id = ${a.daten.id!}`)[0].bereich, "gewerbe");
});

test("Rechte: Import-Zugang liest nichts, Lese-Zugang lädt nichts hoch", async () => {
  const mit = (token: string, pfad: string, methode = "GET") => fetch(basis + pfad, { method: methode, headers: { authorization: `Bearer ${token}` } });
  const info = (await (await mit(importToken, "/api/v1/info")).json()) as { rechte: string[] };
  assert.deepEqual(info.rechte, ["belege_importieren"]);
  assert.equal((await mit(importToken, "/api/v1/kraftstoff?seit=2026-01-01")).status, 403);
  assert.equal((await mit(importToken, "/api/v1/actual/kategorien")).status, 403);
  assert.equal((await mit(importToken, "/api/bons")).status, 401);
  assert.equal((await mit(importToken, "/api/v1/info", "DELETE")).status, 405);
  assert.equal((await mit(leseToken, "/api/v1/kraftstoff?seit=2026-01-01")).status, 200);
  assert.equal((await hochladen(pdf("lesen"), {}, leseToken)).status, 403);
  assert.equal((await hochladen(pdf("ohne"), {}, null)).status, 401);
  // Sitzungs-Cookie allein reicht für /api/v1 nicht
  assert.equal((await fetch(`${basis}/api/v1/belege`, { method: "POST", headers: { cookie } })).status, 401);
});

test("Liste filtert nach Bereich, Speichern ändert ihn", async () => {
  type Liste = { bons: { id: number; bereich: string }[]; gesamt: number };
  const liste = async (b: string) => (await (await mitSitzung(`/api/bons?bereich=${b}`)).json()) as Liste;
  const gewerbe = await liste("gewerbe");
  assert.ok(gewerbe.gesamt >= 2 && gewerbe.bons.every((b) => b.bereich === "gewerbe"));
  const { id } = gewerbe.bons[0];
  const put = (bereich?: string) => mitSitzung(`/api/bons/${id}`, "PUT", { haendler: "Muster", datum: null, summe_cent: null, notiz: null, positionen: [], bereich });
  assert.equal((await put("privat")).status, 200);
  assert.ok((await liste("privat")).bons.some((b) => b.id === id));
  assert.equal((await put()).status, 200); // ohne Angabe bleibt der Bereich
  assert.ok((await liste("privat")).bons.some((b) => b.id === id));
  assert.equal((await put("quatsch")).status, 400);
});

test("Texterkennung überschreibt die Bestellnummer aus dem Import nicht", async () => {
  const fertig = async (id: number) => {
    for (let i = 0; i < 80; i++) {
      const [b] = await sql`select status, fehler, bestellnummer from bons where id = ${id}`;
      if (!["neu", "in_arbeit"].includes(b.status)) return b;
      await new Promise((ok) => setTimeout(ok, 250));
    }
    throw new Error("wird nicht gelesen");
  };
  const imp = await hochladen(pdf("KI-Test Import"), { bestellnummer: "000-0000008-0000008" });
  const f = new FormData();
  f.append("dateien", new Blob([new Uint8Array(pdf("KI-Test Hand"))]), "hand.pdf");
  const [hand] = (await (await fetch(`${basis}/api/bons`, { method: "POST", headers: { cookie }, body: f })).json()) as { id: number }[];
  const [a, b] = [await fertig(imp.daten.id!), await fertig(hand.id)];
  assert.deepEqual([a.status, a.fehler, a.bestellnummer], ["erkannt", null, "000-0000008-0000008"]);
  assert.deepEqual([b.status, b.bestellnummer], ["erkannt", "999-9999999-9999999"]);
});

test("widerrufener Zugang funktioniert sofort nicht mehr", async () => {
  const zugaenge = (await (await mitSitzung("/api/api-tokens")).json()) as { id: number; art: string }[];
  assert.equal((await mitSitzung(`/api/api-tokens/${zugaenge.find((z) => z.art === "import")!.id}`, "DELETE")).status, 200);
  assert.equal((await hochladen(pdf("widerrufen"))).status, 401);
});
