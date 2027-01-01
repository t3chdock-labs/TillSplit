import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeAddress, skipActual, testConnection, upload } from "../src/uploader.js";

const invoice = (n, more = {}) => ({ orderId: `000-0000000-000000${n}`, date: "2026-11-03", seller: "Muster", totalCents: 1999, area: "privat", documentId: "d", fileName: "a.pdf", bytes: new TextEncoder().encode(`%PDF ${n}`), ...more });
const json = (status, body) => new Response(JSON.stringify(body), { status });
const base = { address: "https://tillsplit.test", token: "ts_x", actualMode: "auto", today: new Date("2026-12-01"), wait: async () => {} };

test("sends all fields, the token and the unchanged PDF", async () => {
  let call;
  const r = await upload([invoice(1, { area: "gewerbe" })], { ...base, fetch: async (url, o) => ((call = { url, o }), json(201, { ergebnis: "neu", id: 1 })) });
  assert.equal(r[0].status, "imported");
  assert.equal(call.url, "https://tillsplit.test/api/v1/belege");
  assert.deepEqual([call.o.method, call.o.headers.authorization, call.o.credentials, call.o.redirect], ["POST", "Bearer ts_x", "omit", "error"]);
  const { datei, ...fields } = Object.fromEntries(call.o.body);
  assert.deepEqual(fields, { quelle: "amazon.de", bestellnummer: "000-0000000-0000001", bestelldatum: "2026-11-03", verkaeufer: "Muster", bestellung_cent: "1999", bereich: "gewerbe", beleg_kennung: "d", ohne_actual: "false" });
  assert.equal(await datei.text(), "%PDF 1");
});

test("existing invoices count as skipped, unknown values are left out", async () => {
  let fields;
  const r = await upload([invoice(1, { seller: null, totalCents: null, documentId: null })], { ...base, fetch: async (_u, o) => ((fields = [...o.body.keys()]), json(200, { ergebnis: "vorhanden", id: null, geloescht: true })) });
  assert.equal(r[0].status, "skipped");
  assert.match(r[0].message, /gelöscht/);
  assert.deepEqual(fields, ["quelle", "bestellnummer", "bestelldatum", "bereich", "ohne_actual", "datei"]);
});

test("a rejected token stops the run, a network error does not", async () => {
  let calls = 0;
  const rejected = await upload([invoice(1), invoice(2)], { ...base, fetch: async () => (calls++, json(401, { fehler: "ungültig" })) });
  assert.equal(calls, 1);
  assert.deepEqual(rejected.map((r) => r.status), ["error", "error"]);
  const flaky = await upload([invoice(1), invoice(2)], { ...base, fetch: async () => (calls++ === 1 ? Promise.reject(new TypeError()) : json(201, { ergebnis: "neu" })) });
  assert.deepEqual(flaky.map((r) => r.status), ["error", "imported"]);
});

test("a full page of text instead of an answer is an error", async () => {
  const r = await upload([invoice(1)], { ...base, fetch: async () => new Response("<html>", { status: 200 }) });
  assert.equal(r[0].status, "error");
});

test("Actual: orders older than 60 days stay out by default", () => {
  const today = new Date("2026-12-31");
  assert.equal(skipActual("auto", "2026-12-01", today), false);
  assert.equal(skipActual("auto", "2026-10-01", today), true);
  assert.equal(skipActual("always", "2020-01-01", today), false);
  assert.equal(skipActual("never", "2026-12-30", today), true);
});

test("address and connection check", async () => {
  assert.equal(normalizeAddress(" tillsplit.example.com/bons "), "https://tillsplit.example.com");
  for (const bad of ["http://tillsplit.example.com", "", "ftp://x", "https://user:pw@example.com"]) assert.equal(normalizeAddress(bad), null);
  const check = (response) => testConnection({ ...base, fetch: async () => response });
  assert.equal((await check(json(200, { version: "1", haushalt: "H", rechte: ["belege_importieren"] }))).ok, true);
  assert.equal((await check(json(200, { rechte: ["bons_sehen"] }))).ok, false);
  assert.equal((await check(json(401, {}))).ok, false);
});
