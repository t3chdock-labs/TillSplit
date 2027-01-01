import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { test } from "node:test";
import { amountFromLines, readInvoiceAmount } from "../src/invoice-amount.js";
import { textPdf } from "./fixtures/pages.js";

test("reads the amount of the invoice, not that of the order summary in front of it", async () => {
  const file = new Uint8Array(textPdf([["Verkauft von Muster GmbH", "Zahlbetrag 11,99 EUR"], ["Rechnungsnummer XX-0815", "Zahlbetrag 14,99 EUR", "Gesamtpreis 14,99 EUR"]]));
  const before = file.slice();
  assert.equal(await readInvoiceAmount(file), 1499);
  assert.deepEqual(file, before, "the original must stay usable for the upload");
  assert.equal(await readInvoiceAmount(new Uint8Array(textPdf([["Rechnung 4711", "Rechnungsbetrag 1.011,99 EUR"]]))), 101199);
});

test("unclear or unreadable: null instead of a guess", async () => {
  assert.equal(amountFromLines([["Rechnungsnummer 1", "Zahlbetrag 1,00 €"], ["Rechnungsnummer 2", "Zahlbetrag 2,00 €"]]), null);
  assert.equal(amountFromLines([["Artikel 5,00 €"]]), null);
  assert.equal(await readInvoiceAmount(new TextEncoder().encode("%PDF-1.4 broken")), null);
});

test("signs, currencies and label order", () => {
  assert.equal(amountFromLines([["Gesamtpreis 9,99 €", "Zahlbetrag -5,00 €"]]), -500);
  assert.equal(amountFromLines([["Gesamtbetrag: EUR 7,50"]]), 750);
});

test("vendored PDF.js is the version from package.json", async () => {
  for (const name of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
    const [a, b] = await Promise.all(["../vendor/pdfjs/", "../node_modules/pdfjs-dist/legacy/build/"].map((d) => fs.readFile(new URL(d + name, import.meta.url))));
    assert.ok(a.equals(b), name);
  }
});
