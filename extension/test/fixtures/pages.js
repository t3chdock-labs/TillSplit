/**
 * Invented Amazon pages. They imitate the structure the selectors expect; all names, numbers and
 * amounts are made up. Never put real order pages here.
 */
const page = (body) => `<!doctype html><html lang="de"><head><title>Meine Bestellungen</title></head><body>${body}</body></html>`;

export const orderCard = ({ id, date, total, menu = true, label = "Bestellung aufgegeben" }) => `
<div class="order-card js-order-card">
  <div class="a-box order-header"><ul>
    <li class="order-header__header-list-item"><div><span>${label}</span></div><div><span>${date}</span></div></li>
    ${total ? `<li class="order-header__header-list-item"><div><span>Summe</span></div><div><span>${total}</span></div></li>` : ""}
    <li class="order-header__header-list-item"><div><span>Versandadresse</span></div><div><span>Erika Muster</span></div></li>
  </ul>
  <div class="yohtmlc-order-id"><span>Bestellnr.</span> <span dir="ltr">${id}</span></div>
  <a href="/your-orders/order-details?orderID=${id}">Bestelldetails anzeigen</a>
  ${menu ? `<a href="/your-orders/invoice/popover?orderId=${id}&amp;ref_=x">Rechnung</a>` : ""}
  </div>
  <a href="/gp/buyagain?asin=B000">Nochmals kaufen</a><a href="/cancel?orderId=${id}">Artikel stornieren</a>
</div>`;

export const ordersPage = ({ cards, count, next }) =>
  page(`<span class="num-orders">${count} Bestellungen</span> aufgegeben in 2026
  ${cards.map(orderCard).join("")}
  <ul class="a-pagination"><li class="a-disabled">Zurück</li>${next ? `<li class="a-last"><a href="${next}">Weiter</a></li>` : `<li class="a-disabled a-last">Weiter</li>`}</ul>`);

export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const invoiceMenu = (links) =>
  `<ul>${links.map(({ n, label }) => `<li><a href="/documents/download/${uuid(n)}/invoice.pdf">${label}</a></li>`).join("")}
  <li><a href="/gp/css/summary/print.html?orderID=x">Druckbare Bestellübersicht</a></li></ul>`;
export const requestOnlyMenu = `<ul><li><a href="/gp/help/contact/contact.html">Rechnung anfordern</a></li><li><a href="/gp/css/summary/print.html?orderID=x">Bestellübersicht drucken</a></li></ul>`;
export const details = (sellers) => page(sellers.map((s) => `<div data-component="orderedMerchant"><span>Verkauf durch: <a href="/x">${s}</a></span></div>`).join(""));
export const signIn = page(`<form name="signIn" action="/ap/signin"><input id="ap_email"></form>`);
export const captcha = page(`<form action="/errors/validateCaptcha"><input id="captchacharacters"></form>`);
export const emptyYear = page(`<span class="num-orders">0 Bestellungen</span><p>Du hast 2025 keine Bestellungen aufgegeben.</p>`);
export const changedLayout = page(`<div class="brand-new-order-tile">Bestellung vom 3. November 2026, 19,99 €</div>`);
export const pdf = (content) => Buffer.from(`%PDF-1.4\n% ${content}\n%%EOF\n`);

/** November 2026: 4 orders on two pages, plus one before and one after the period */
const id = (n) => `000-000000${n}-000000${n}`;
export const ID = id;
export const PAGE_2 = "/your-orders/orders?timeFilter=year-2026&startIndex=10";
export const page1 = ordersPage({
  count: 6, next: PAGE_2,
  cards: [
    { id: id(6), date: "2. Dezember 2026", total: "5,00 €" },
    { id: id(5), date: "30. November 2026", total: "1.234,56 €" },
    { id: id(4), date: "12. November 2026", total: "EUR 20,00" },
  ],
});
export const page2 = ordersPage({
  count: 6,
  cards: [
    { id: id(3), date: "5. November 2026", total: "9,99 €" },
    { id: id(2), date: "1. November 2026", menu: false },
    { id: id(1), date: "31. Oktober 2026", total: "7,00 €" },
  ],
});
export const MENUS = {
  [id(6)]: invoiceMenu([{ n: 60, label: "Rechnung 1" }]),
  [id(5)]: invoiceMenu([{ n: 51, label: "Rechnung 1" }, { n: 52, label: "Rechnung 2" }, { n: 53, label: "Gutschrift 1" }]),
  [id(4)]: invoiceMenu([{ n: 41, label: "Rechnung" }]),
  [id(3)]: requestOnlyMenu,
};
export const SELLERS = { [id(5)]: ["Muster & Söhne GmbH", "Beispiel Versand"], [id(4)]: [] };
