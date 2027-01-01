import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import "../src/selectors.js";
import "../src/parser.js";
import * as F from "./fixtures/pages.js";

const P = globalThis.AmazonParser;
const doc = (html) => new JSDOM(html).window.document;
const ORDERS = "https://www.amazon.de/your-orders/orders";

test("dates and amounts", () => {
  assert.equal(P.parseDate("Bestellt am 3. März 2026"), "2026-03-03");
  assert.equal(P.parseDate("12. Dez. 2026"), "2026-12-12");
  for (const bad of ["", null, "2026-03-03", "3. Foo 2026", "45. Mai 2026", "1. J 2026"]) assert.equal(P.parseDate(bad), null);
  assert.equal(P.parseCents("1.234,56 €"), 123456);
  assert.equal(P.parseCents("EUR 20,00"), 2000);
  assert.equal(P.parseCents("0,00\u00a0€"), 0);
  assert.equal(P.parseCents("19,99 $"), null);
});

test("order page: number, date, total, invoice menu, next page", () => {
  const p = P.parseOrders(doc(F.page1));
  assert.equal(p.recognized, true);
  assert.equal(p.announced, 6);
  assert.equal(p.nextUrl, `https://www.amazon.de${F.PAGE_2.replace("&amp;", "&")}`);
  assert.deepEqual(p.orders[1], {
    orderId: F.ID(5), date: "2026-11-30", totalCents: 123456,
    invoiceMenuUrl: `https://www.amazon.de/your-orders/invoice/popover?orderId=${F.ID(5)}&ref_=x`,
  });
  const last = P.parseOrders(doc(F.page2));
  assert.equal(last.nextUrl, null);
  assert.deepEqual([last.orders[1].invoiceMenuUrl, last.orders[1].totalCents], [null, null]);
});

test("empty year is fine, a changed layout is not", () => {
  assert.deepEqual([P.parseOrders(doc(F.emptyYear)).recognized, P.parseOrders(doc(F.emptyYear)).orders.length], [true, 0]);
  assert.equal(P.parseOrders(doc(F.changedLayout)).recognized, false);
  const noDate = P.parseOrders(doc(F.ordersPage({ count: 1, cards: [{ id: F.ID(1), date: "?", total: "1,00 €" }] })));
  assert.deepEqual([noDate.recognized, noDate.broken], [false, 1]);
});

test("invoice menu: several invoices, credit note, nothing on offer, unknown", () => {
  const m = P.parseInvoiceMenu(doc(F.MENUS[F.ID(5)]));
  assert.deepEqual(m.documents.map((d) => [d.label, d.creditNote, d.documentId]), [["Rechnung 1", false, F.uuid(51)], ["Rechnung 2", false, F.uuid(52)], ["Gutschrift 1", true, F.uuid(53)]]);
  assert.deepEqual(P.parseInvoiceMenu(doc(F.requestOnlyMenu)), { recognized: true, documents: [] });
  assert.equal(P.parseInvoiceMenu(doc("<p>Etwas Neues</p>")).recognized, false);
});

test("sellers", () => {
  assert.equal(P.parseSeller(doc(F.details(["Muster & Söhne GmbH", "Beispiel Versand"]))), "Muster & Söhne GmbH, Beispiel Versand");
  assert.equal(P.parseSeller(doc(F.details([]))), null);
});

test("sign-in and captcha pages are detected", () => {
  assert.equal(P.detectBlock(doc(F.signIn), ORDERS), "signin");
  assert.equal(P.detectBlock(doc("<p></p>"), "https://www.amazon.de/ap/signin?x=1"), "signin");
  assert.equal(P.detectBlock(doc("<p></p>"), "https://example.com/"), "signin");
  assert.equal(P.detectBlock(doc(F.captcha), ORDERS), "captcha");
  assert.equal(P.detectBlock(doc("<p></p>"), "https://www.amazon.de/ap/cvf/request"), "captcha");
  assert.equal(P.detectBlock(doc(F.page1), ORDERS), null);
});

test("only known read-only addresses are allowed", () => {
  assert.ok(P.allowedUrl(`/documents/download/${F.uuid(1)}/invoice.pdf`, "document"));
  for (const url of ["/cancel?orderId=1", "/gp/buyagain", "https://example.com/documents/download/x", "javascript:alert(1)", "http://www.amazon.de/documents/download/x", "/documents/download/../../cancel"]) {
    assert.equal(P.allowedUrl(url, "document"), null, url);
  }
});
