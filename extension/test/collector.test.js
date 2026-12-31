import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { collect } from "../src/collector.js";
import "../src/parser.js";
import * as F from "./fixtures/pages.js";

const P = globalThis.AmazonParser;
const doc = (html) => new JSDOM(html).window.document;
const PERIOD = { from: "2026-11-01", to: "2026-11-30" };

/** Stands in for the Amazon tab; `override(name, url)` can replace single answers */
function fakeTab(override = () => undefined) {
  const requests = [];
  let current;
  return {
    requests,
    open: async (url) => void (current = url),
    async call(name, url = current) {
      requests.push(`${name} ${url}`);
      const special = override(name, url, requests);
      if (special) return special;
      const u = new URL(url);
      const id = u.searchParams.get("orderId") ?? u.searchParams.get("orderID");
      if (name === "readOrders") return { data: P.parseOrders(doc(u.searchParams.get("startIndex") === "0" ? F.page1 : F.page2)) };
      if (name === "readInvoiceMenu") return { data: P.parseInvoiceMenu(doc(F.MENUS[id])) };
      if (name === "readSeller") return { data: P.parseSeller(doc(F.details(F.SELLERS[id]))) };
      return { data: F.pdf(url).toString("base64") };
    },
  };
}
async function run(tab, extra = {}) {
  let pauses = 0;
  const blocks = [];
  const result = await collect({ ...PERIOD, tab, pause: async () => void pauses++, waitForUser: async (b) => void blocks.push(b), ...extra });
  return { ...result, pauses, blocks };
}

test("collects all pages, several invoices and credit notes within the period", async () => {
  const tab = fakeTab();
  const r = await run(tab);
  assert.equal(r.fatal, null);
  assert.equal(r.orderCount, 4);
  assert.deepEqual(r.invoices.map((i) => [i.orderId, i.label, i.creditNote]), [[F.ID(5), "Rechnung 1", false], [F.ID(5), "Rechnung 2", false], [F.ID(5), "Gutschrift 1", true], [F.ID(4), "Rechnung", false]]);
  assert.deepEqual([r.invoices[0].seller, r.invoices[0].date, r.invoices[0].totalCents, r.invoices[3].seller], ["Muster & Söhne GmbH, Beispiel Versand", "2026-11-30", 123456, null]);
  assert.match(r.invoices[0].sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(r.withoutInvoice.map((o) => [o.orderId, o.reason]), [[F.ID(3), "not-offered"], [F.ID(2), "no-menu"]]);
  assert.ok(r.withoutInvoice[0].orderUrl.endsWith(`orderID=${F.ID(3)}`));
  assert.deepEqual([r.errors, r.warnings], [[], []]);
  // a pause before every single request
  assert.equal(r.pauses, tab.requests.length);
});

test("stops at sign-in and captcha, asks the user, then repeats the same step", async () => {
  let n = 0;
  const tab = fakeTab((name) => (name === "readOrders" && n++ === 0 ? { block: "signin" } : name === "readDocument" && n++ === 3 ? { block: "captcha" } : undefined));
  const r = await run(tab);
  assert.deepEqual(r.blocks, ["signin", "captcha"]);
  assert.equal(r.invoices.length, 4);
});

test("changed layout is an error, not '0 invoices'", async () => {
  const r = await run(fakeTab((name) => (name === "readOrders" ? { data: P.parseOrders(doc(F.changedLayout)) } : undefined)));
  assert.equal(r.fatal, "layout");
  const noMenus = F.ordersPage({ count: 1, cards: [{ id: F.ID(1), date: "3. November 2026", total: "1,00 €", menu: false }] });
  assert.equal((await run(fakeTab((name) => (name === "readOrders" ? { data: P.parseOrders(doc(noMenus)) } : undefined)))).fatal, "no-menus");
});

test("warns when Amazon announces more orders than were found", async () => {
  const page = F.ordersPage({ count: 3, cards: [{ id: F.ID(1), date: "3. November 2026", total: "1,00 €" }] });
  const r = await run(fakeTab((name) => (name === "readOrders" ? { data: P.parseOrders(doc(page)) } : name === "readInvoiceMenu" ? { data: P.parseInvoiceMenu(doc(F.requestOnlyMenu)) } : undefined)));
  assert.deepEqual(r.warnings, [{ code: "incomplete", year: 2026, found: 1, announced: 3 }]);
});

test("a single failed PDF does not stop the run", async () => {
  const r = await run(fakeTab((name, url) => (name === "readDocument" && url.includes(F.uuid(52)) ? { error: "format" } : undefined)));
  assert.equal(r.invoices.length, 3);
  assert.deepEqual(r.errors.map((e) => [e.orderId, e.label, e.code]), [[F.ID(5), "Rechnung 2", "format"]]);
});

test("cancel keeps what was collected", async () => {
  const controller = new AbortController();
  const tab = fakeTab((name, _url, all) => void (all.filter((x) => x.startsWith("readDocument")).length === 2 && controller.abort()));
  const r = await run(tab, { signal: controller.signal });
  assert.equal(r.fatal, "cancelled");
  assert.equal(r.invoices.length, 2);
});

test("periods across a year boundary read both years", async () => {
  const tab = fakeTab((name, url) => (name === "readOrders" && url.includes("year-2025") ? { data: P.parseOrders(doc(F.emptyYear)) } : undefined));
  const r = await run(tab, { from: "2025-12-01", to: "2026-10-31" });
  assert.equal(r.orderCount, 1);
  assert.ok(tab.requests.some((x) => x.includes("year-2025")));
});
