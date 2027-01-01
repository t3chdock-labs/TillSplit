/**
 * Walks through the order history and collects invoices, one request at a time.
 * Knows nothing about the DOM or chrome.*: the tab, the pauses and the user prompt are passed in.
 */
import "./selectors.js";

const A = globalThis.AMAZON;

/** Ends the run; whatever was collected so far is kept */
export class CollectError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/**
 * Checksum of a PDF without the values that change each time the same document is generated
 * (creation date, modification date, file id). For comparison only: the PDF itself is never altered.
 */
export async function contentKey(bytes) {
  const raw = new TextDecoder("latin1").decode(bytes)
    .replace(/\/(?:CreationDate|ModDate)\s*(?:\((?:\\[^]|[^\\)])*\)|<[0-9A-Fa-f\s]*>)/g, "")
    .replace(/\/ID\s*\[\s*(?:<[0-9A-Fa-f\s]*>\s*){2}\]/g, "")
    .replace(/<(xmp:(?:CreateDate|ModifyDate|MetadataDate)|xmpMM:(?:DocumentID|InstanceID))>[^<]*<\/\1>/g, "");
  return sha256Hex(new TextEncoder().encode(raw));
}
const fromBase64 = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

/**
 * @param from, to      first and last order date (YYYY-MM-DD, inclusive)
 * @param tab           WorkTab: open(url), call(name, ...args)
 * @param pause         waits a few seconds before every request to Amazon
 * @param waitForUser   called with "signin" | "captcha" | "throttled"; resolves when the user wants to go on
 * @param onProgress    called with { phase, orders, order?, total?, documents }
 * @param signal        AbortSignal of the cancel button
 */
export async function collect({ from, to, tab, pause, waitForUser, onProgress = () => {}, signal }) {
  const result = { invoices: [], withoutInvoice: [], errors: [], warnings: [], duplicates: 0, fatal: null };
  const orders = new Map();

  /** One request; repeats it after the user has dealt with a sign-in or security page */
  const request = async (run) => {
    for (;;) {
      signal?.throwIfAborted();
      await pause();
      signal?.throwIfAborted();
      const answer = await run();
      if (!answer.block) return answer;
      await waitForUser(answer.block);
    }
  };

  const readHistory = async () => {
    for (let year = Number(to.slice(0, 4)); year >= Number(from.slice(0, 4)); year--) {
      const visited = new Set();
      const inYear = new Set();
      let announced = null;
      let reachedStart = false;
      for (let url = A.ordersUrl(year); url; ) {
        if (visited.has(url)) throw new CollectError("layout");
        visited.add(url);
        const current = url;
        const { data: page } = await request(async () => {
          await tab.open(current);
          return tab.call("readOrders");
        });
        if (!page?.recognized) throw new CollectError("layout");
        announced ??= page.announced;
        for (const o of page.orders) {
          inYear.add(o.orderId);
          if (o.date >= from && o.date <= to) orders.set(o.orderId, o);
        }
        onProgress({ phase: "history", orders: orders.size, documents: 0 });
        // newest first: once a whole page is older than the period, the rest is too
        reachedStart = page.orders.length > 0 && page.orders.every((o) => o.date < from);
        url = reachedStart ? null : page.nextUrl;
      }
      if (!reachedStart && announced != null && inYear.size < announced) {
        result.warnings.push({ code: "incomplete", year, found: inYear.size, announced });
      }
    }
  };

  const readOrder = async (order) => {
    const base = { orderId: order.orderId, date: order.date, totalCents: order.totalCents, orderUrl: A.orderUrl(order.orderId) };
    if (!order.invoiceMenuUrl) return void result.withoutInvoice.push({ ...base, reason: "no-menu" });
    const menu = await request(() => tab.call("readInvoiceMenu", order.invoiceMenuUrl));
    if (!menu.data?.recognized) return void result.errors.push({ ...base, code: menu.error ?? "layout" });
    if (!menu.data.documents.length) return void result.withoutInvoice.push({ ...base, reason: "not-offered" });

    // the seller is nice to have: no error if the page does not show one
    const { data: seller = null } = await request(() => tab.call("readSeller", base.orderUrl));
    const known = new Set();
    let count = 0;
    for (const doc of menu.data.documents) {
      // the same document linked twice in one menu: no need to load it again
      const idKey = doc.documentId && `id:${doc.documentId}`;
      if (idKey && known.has(idKey)) {
        result.duplicates++;
        continue;
      }
      const file = await request(() => tab.call("readDocument", doc.url));
      if (file.data == null) {
        result.errors.push({ ...base, label: doc.label, code: file.error ?? "network" });
        continue;
      }
      const bytes = fromBase64(file.data);
      const sha256 = await sha256Hex(bytes);
      // the same document under another id, possibly generated anew for each download
      const key = await contentKey(bytes);
      const duplicate = known.has(key);
      known.add(key);
      if (idKey) known.add(idKey);
      if (duplicate) {
        result.duplicates++;
        continue;
      }
      count++;
      result.invoices.push({ ...base, seller, label: doc.label, creditNote: doc.creditNote, documentId: doc.documentId, sha256, bytes, fileName: `amazon_${order.orderId}_${count}.pdf` });
    }
  };

  try {
    await readHistory();
    const list = [...orders.values()];
    for (const [i, order] of list.entries()) {
      onProgress({ phase: "invoices", orders: list.length, order: i + 1, documents: result.invoices.length });
      await readOrder(order);
    }
    // orders, but not a single invoice menu: more likely a changed page than a real result
    if (list.length && list.every((o) => !o.invoiceMenuUrl)) result.fatal = "no-menus";
  } catch (e) {
    result.fatal = signal?.aborted ? "cancelled" : e instanceof CollectError ? e.code : ["tab-closed", "timeout"].includes(e.message) ? e.message : "unexpected";
  }
  result.orderCount = orders.size;
  return result;
}
