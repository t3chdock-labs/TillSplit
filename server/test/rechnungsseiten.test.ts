import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { test } from "node:test";
import { ersteRechnungsseite, ohneBestelluebersicht } from "../src/rechnungsseiten.js";

const NR = "000-0000000-0000001";
const uebersicht = `Quittung\nErika Muster      Verkauft von Muster GmbH\nZahlbetrag 11,99 €\nRechnungsadresse Lieferadresse\nBestellnummer ${NR}\nGesamtpreis 11,99 €\nSeite 1 von 1`;
const rechnung = `Rechnung\nErika Muster      Verkauft von BEISPIEL HANDEL\nRechnungsnummer XX1\nZahlbetrag 14,99 €\nBestellnummer ${NR}\nSeite 1 von 1`;

test("vorangestellte Bestellübersicht wird erkannt", () => {
  assert.equal(ersteRechnungsseite([uebersicht, rechnung]), 1);
  assert.equal(ersteRechnungsseite([uebersicht, uebersicht, rechnung, "Seite 2 von 2"]), 2);
});

test("im Zweifel wird alles gelesen", () => {
  const faelle: Record<string, string[]> = {
    "einseitig": [rechnung],
    "ohne Rechnungsnummer": [uebersicht, uebersicht],
    "Übersicht dahinter": [rechnung, uebersicht],
    "andere Bestellung": [uebersicht.replace(NR, "000-0000000-0000002"), rechnung],
    "erste Seite ist selbst eine Rechnung": [`Rechnung 4711\n${uebersicht}`, rechnung],
    "Nummer erst auf der Folgeseite": [uebersicht, rechnung.replace("Seite 1 von 1", "Seite 2 von 2")],
    "Übersicht ohne Betrag": [uebersicht.replace(/\d+,\d\d €/g, ""), rechnung],
    "gleicher Verkäufer": [uebersicht.replace("Muster GmbH", "Beispiel Handel"), rechnung],
    "Verkäufer unbekannt": [uebersicht.replace("Verkauft von Muster GmbH", ""), rechnung],
    "keine Bestellnummer": [uebersicht.replace(NR, ""), rechnung.replace(NR, "")],
    "leer": [],
  };
  for (const [name, seiten] of Object.entries(faelle)) assert.equal(ersteRechnungsseite(seiten), 0, name);
});

const poppler = (() => {
  try {
    execFileSync("pdfseparate", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("echte PDF-Datei: nur die Rechnungsseite bleibt", { skip: poppler ? false : "poppler ist nicht installiert" }, async () => {
  const original = await fs.readFile(new URL("daten/uebersicht-vor-rechnung.pdf", import.meta.url));
  const ergebnis = await ohneBestelluebersicht(original);
  assert.equal(ergebnis?.weggelassen, 1);
  const text = execFileSync("pdftotext", ["-layout", "-", "-"], { input: ergebnis.pdf }).toString();
  assert.match(text, /14,99/);
  assert.doesNotMatch(text, /11,99|Backmischung/);
  assert.equal(await ohneBestelluebersicht(ergebnis.pdf), null);
});

test("unlesbares PDF wird ganz gelesen", async () => {
  assert.equal(await ohneBestelluebersicht(Buffer.from("kein PDF")), null);
});
