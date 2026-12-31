/**
 * Runs inside the Amazon work tab and uses the session the user already has there.
 * It never touches cookies or form fields and only sends GET requests to the paths in selectors.js.
 */
globalThis.AmazonAgent = (() => {
  const P = globalThis.AmazonParser;
  const MAX_PDF_BYTES = 25 * 1024 * 1024;

  async function get(url, kind) {
    if (!P.allowedUrl(url, kind)) return { error: "address" };
    let response;
    try {
      response = await fetch(url, { credentials: "same-origin", signal: AbortSignal.timeout(60_000) });
    } catch {
      return { error: "network" };
    }
    if (response.status === 429 || response.status === 503) return { block: "throttled" };
    const type = response.headers.get("content-type") ?? "";
    // sign-in and captcha pages come back as HTML with status 200
    if (/html/i.test(type)) {
      const doc = new DOMParser().parseFromString(await response.text(), "text/html");
      const block = P.detectBlock(doc, response.url);
      if (block) return { block };
      return response.ok ? { doc } : { error: `http ${response.status}` };
    }
    return response.ok ? { response } : { error: `http ${response.status}` };
  }

  /** The order history is read from the rendered page; its content may arrive after loading */
  async function readOrders() {
    for (let waited = 0; ; waited += 500) {
      const block = P.detectBlock(document, location.href);
      if (block) return { block };
      const data = P.parseOrders(document);
      if (data.recognized || waited >= 10_000) return { data };
      await new Promise((ok) => setTimeout(ok, 500));
    }
  }

  async function readHtml(url, kind, parse) {
    const { doc, response, ...rest } = await get(url, kind);
    return doc ? { data: parse(doc) } : response ? { error: "format" } : rest;
  }

  async function readDocument(url) {
    const { doc, response, ...rest } = await get(url, "document");
    if (doc) return { error: "format" };
    if (!response) return rest;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_PDF_BYTES) return { error: "size" };
    if (String.fromCharCode(...bytes.subarray(0, 4)) !== "%PDF") return { error: "format" };
    // only JSON-like values can leave the tab
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { data: btoa(binary) };
  }

  return {
    readOrders,
    readInvoiceMenu: (url) => readHtml(url, "invoiceMenu", P.parseInvoiceMenu),
    readSeller: (url) => readHtml(url, "details", P.parseSeller),
    readDocument,
  };
})();
