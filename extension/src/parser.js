/**
 * Turns Amazon pages into plain data. Pure functions on a Document, no network access.
 * Classic script like selectors.js; needs globalThis.AMAZON.
 */
globalThis.AmazonParser = (() => {
  const A = globalThis.AMAZON;
  const MONTHS = ["januar", "februar", "märz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "dezember"];

  const all = (root, selectors) => {
    for (const s of selectors) {
      const found = [...root.querySelectorAll(s)];
      if (found.length) return found;
    }
    return [];
  };
  /** Visible text; separate elements stay separate words ("Summe" + "5,00 €" must not become "Summe5,00 €") */
  function text(el) {
    if (!el) return "";
    const parts = [];
    const visit = (node) => {
      if (node.nodeType === 3) parts.push(node.data);
      else if (!/^(?:script|style|noscript|template)$/i.test(node.nodeName)) node.childNodes.forEach(visit);
    };
    visit(el);
    return parts.join(" ").replace(/[\s\u00a0\u200e\u200f]+/g, " ").trim();
  }

  /** "3. November 2026" -> "2026-11-03" */
  function parseDate(value) {
    const m = /(\d{1,2})\.\s*([A-Za-zäÄ]+)\.?\s+(\d{4})/.exec(value ?? "");
    if (!m) return null;
    const name = m[2].toLowerCase();
    const month = name.length < 3 ? -1 : MONTHS.findIndex((x) => x.startsWith(name));
    const day = Number(m[1]);
    if (month < 0 || day < 1 || day > 31) return null;
    return `${m[3]}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  /** "1.234,56 €" or "EUR 1.234,56" -> 123456; other currencies -> null */
  function parseCents(value) {
    const m = /(?:€|EUR)\s*(-?\d{1,3}(?:\.\d{3})+|-?\d+),(\d{2})|(-?\d{1,3}(?:\.\d{3})+|-?\d+),(\d{2})\s*(?:€|EUR)/.exec((value ?? "").replace(/\u00a0/g, " "));
    if (!m) return null;
    return Number((m[1] ?? m[3]).replace(/\./g, "") + (m[2] ?? m[4]));
  }

  /** Absolute URL if it is one of the known read-only Amazon addresses, else null */
  function allowedUrl(href, kind) {
    let url;
    try {
      url = new URL(href, A.origin);
    } catch {
      return null;
    }
    return url.origin === A.origin && A.allowedPaths[kind].some((p) => p.test(url.pathname)) ? url.href : null;
  }

  /** Does this page need the user (sign-in, captcha, security check)? */
  function detectBlock(doc, url) {
    const { origin, pathname } = new URL(url);
    if (origin !== A.origin) return "signin";
    if (A.securityPath.test(pathname) || all(doc, A.captcha).length) return "captcha";
    if (A.signInPath.test(pathname) || all(doc, A.signInForm).length) return "signin";
    return null;
  }

  function invoiceMenuUrl(card) {
    for (const link of all(card, A.invoiceMenuLink)) {
      const url = allowedUrl(link.getAttribute("href"), "invoiceMenu");
      if (url) return url;
    }
    for (const el of card.querySelectorAll(A.popoverTrigger)) {
      try {
        const url = allowedUrl(JSON.parse(el.getAttribute("data-a-popover")).url ?? "", "invoiceMenu");
        if (url) return url;
      } catch {
        // not JSON: some other popover
      }
    }
    return null;
  }

  function parseCard(card) {
    const orderId = A.orderId.exec(text(all(card, A.orderIdField)[0]))?.[0] ?? A.orderId.exec(text(card))?.[0] ?? null;
    let date = null;
    let totalCents = null;
    for (const item of all(card, A.headerItem)) {
      const value = text(item);
      if (!date && A.dateLabel.test(value)) date = parseDate(value);
      if (totalCents == null && A.totalLabel.test(value)) totalCents = parseCents(value);
    }
    return { orderId, date, totalCents, invoiceMenuUrl: invoiceMenuUrl(card) };
  }

  /** One page of the order history. `recognized: false` means Amazon's layout is not understood. */
  function parseOrders(doc) {
    const cards = all(doc, A.orderCard);
    // nested matches (a card inside a card) would count orders twice
    const outer = cards.filter((c) => !cards.some((o) => o !== c && o.contains(c)));
    const orders = outer.map(parseCard);
    const countText = text(all(doc, A.orderCount)[0]);
    const announced = /\d/.test(countText) ? Number(countText.replace(/\D/g, "")) : null;
    const next = all(doc, A.nextPage)[0]?.getAttribute("href");
    const empty = !orders.length && (announced === 0 || A.emptyHistory.test(text(doc.body)));
    const broken = orders.filter((o) => !o.orderId || !o.date).length;
    return {
      recognized: empty || (orders.length > 0 && !broken && !(next && !allowedUrl(next, "orders"))),
      orders,
      broken,
      announced,
      nextUrl: next ? allowedUrl(next, "orders") : null,
    };
  }

  /** Content of the "Rechnung" menu: all PDFs, including several per order and credit notes */
  function parseInvoiceMenu(doc) {
    const seen = new Set();
    const documents = [];
    for (const selector of A.documentLink) {
      for (const link of doc.querySelectorAll(selector)) {
        const url = allowedUrl(link.getAttribute("href"), "document");
        if (!url || seen.has(url)) continue;
        seen.add(url);
        const label = text(link) || "Rechnung";
        documents.push({ url, label, creditNote: A.creditNote.test(label), documentId: A.documentId.exec(url)?.[1] ?? null });
      }
    }
    return { recognized: documents.length > 0 || A.otherMenuEntry.test(text(doc.body)), documents };
  }

  /** Sellers named on the order details page, joined; null if none is shown */
  function parseSeller(doc) {
    const names = new Set();
    for (const block of all(doc, A.sellerBlock)) {
      const m = A.sellerText.exec(text(block));
      if (m) names.add(m[1].replace(/\s*(?:Produktsupport|Frage(?:n)? (?:zum|an)|Verkäuferprofil|Rückgabe).*$/i, "").trim());
    }
    names.delete("");
    return names.size ? [...names].join(", ").slice(0, 200) : null;
  }

  return { parseDate, parseCents, allowedUrl, detectBlock, parseOrders, parseInvoiceMenu, parseSeller };
})();
