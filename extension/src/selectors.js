/**
 * Everything that depends on Amazon's page structure lives in this one file.
 * If Amazon changes its pages, this is the only place to adjust.
 *
 * Classic script (no import/export): it is injected into the Amazon tab and also loaded by the tests.
 * Selector lists are tried in order; the first one that matches wins.
 */
globalThis.AMAZON = {
  origin: "https://www.amazon.de",

  /** Order history of one year, newest first */
  ordersUrl: (year) => `https://www.amazon.de/your-orders/orders?timeFilter=year-${year}&startIndex=0`,
  orderUrl: (orderId) => `https://www.amazon.de/your-orders/order-details?orderID=${encodeURIComponent(orderId)}`,

  /** The extension only ever requests these paths (GET). Anything else is refused. */
  allowedPaths: {
    orders: [/^\/your-orders\/orders\/?$/, /^\/gp\/your-account\/order-history(\/|$)/, /^\/gp\/css\/order-history(\/|$)/],
    details: [/^\/your-orders\/order-details\/?$/, /^\/gp\/your-account\/order-details(\/|$)/],
    invoiceMenu: [/^\/your-orders\/invoice\//, /^\/gp\/shared-cs\/ajax\/invoice\//],
    document: [/^\/documents\/download\//, /^\/gp\/invoice\/download/],
  },

  orderId: /\b(?:\d{3}|D\d{2})-\d{7}-\d{7}\b/,

  orderCard: [".js-order-card", ".order-card", "#ordersContainer .order"],
  orderIdField: [".yohtmlc-order-id", "[class*='order-id']"],
  headerItem: [".order-header__header-list-item", ".order-info .a-column", ".order-header .a-column"],
  dateLabel: /Bestellung aufgegeben|Bestellt am|Bestelldatum|Abonnement (?:berechnet|abgerechnet) am/i,
  totalLabel: /^\s*(?:Summe|Gesamtsumme|Gesamtbetrag|Gesamt)\b/i,
  orderCount: [".num-orders"],
  nextPage: ["ul.a-pagination li.a-last:not(.a-disabled) a[href]"],
  /** Shown when the chosen year has no orders at all */
  emptyHistory: /(?:keine|0) Bestellungen|noch keine Bestellung/i,

  /** Link that opens the "Rechnung" menu; older pages keep the address in a data attribute */
  invoiceMenuLink: ["a[href*='/invoice/popover']", "a[href*='/ajax/invoice/']"],
  popoverTrigger: "[data-a-popover]",
  detailsLink: ["a[href*='/your-orders/order-details']", "a[href*='/order-details']"],

  /** Inside the invoice menu */
  documentLink: ["a[href*='/documents/download/']", "a[href*='/invoice/download']"],
  documentId: /\/documents\/download\/([0-9a-f-]{16,})/i,
  creditNote: /Gutschrift|Rechnungskorrektur|Korrekturrechnung|Storno|Erstattung/i,
  /** Known entries that are not a PDF invoice (menu understood, but nothing to download) */
  otherMenuEntry: /Rechnung anfordern|Bestell(?:ung|übersicht|zusammenfassung)[^]*(?:drucken|anzeigen)|druckbare|Rechnung (?:ist )?(?:noch )?nicht verfügbar|keine Rechnung/i,

  /** Order details: seller lines */
  sellerBlock: ["[data-component='orderedMerchant']", ".od-shipments .a-size-small", ".yohtmlc-item .a-size-small"],
  sellerText: /Verkauf(?:t)? durch:?\s*([^\n]+)/i,

  /** Pages where the user has to act; the extension stops there */
  signInPath: /^\/ap\/(?!cvf)/,
  securityPath: /^\/(?:errors\/validateCaptcha|ap\/cvf|ax\/)/,
  captcha: ["form[action*='validateCaptcha']", "#captchacharacters", "#auth-captcha-image", "form[action*='/ap/cvf']", "#aa-challenge-whole-page-iframe"],
  signInForm: ["form[name='signIn']", "#ap_email", "#ap_password"],
};
