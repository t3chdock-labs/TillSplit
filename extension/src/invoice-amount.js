/**
 * Reads the amount of a single invoice from its PDF, for display only.
 * The order total is no substitute: an order can have several invoices.
 * PDF.js runs locally from vendor/; nothing is sent anywhere.
 */
import { getDocument, GlobalWorkerOptions } from "../vendor/pdfjs/pdf.min.mjs";

GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;

const INVOICE_NUMBER = /(?:Rechnungs|Gutschrifts?|Beleg)-?\s?(?:nummer|nr)\b/i;
/** Tried in order; the first label found on the relevant pages decides */
const AMOUNT_LABELS = [/^Zahlbetrag\b/i, /^Rechnungs(?:betrag|summe)\b/i, /^(?:Gutschriftsbetrag|Erstattungsbetrag)\b/i, /^(?:Gesamtbetrag|Gesamtsumme|Endbetrag)\b/i, /^Gesamtpreis\b/i];
const AMOUNT = /(-?)\s?(?:(?:€|EUR)\s*)?(-?)(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})(?!\d)/g;

/**
 * pages: one array of text lines per page -> cents, or null if missing or ambiguous.
 * Amazon puts an order summary of another seller's item in front of some invoices: if any page
 * shows an invoice number, only such pages count.
 */
export function amountFromLines(pages) {
  const numbered = pages.filter((lines) => lines.some((l) => INVOICE_NUMBER.test(l)));
  const lines = (numbered.length ? numbered : pages).flat();
  for (const label of AMOUNT_LABELS) {
    const values = new Set();
    for (const line of lines) {
      if (!label.test(line)) continue;
      const found = [...line.matchAll(AMOUNT)].at(-1);
      if (found) values.add(Number(found[3].replace(/\./g, "") + found[4]) * (found[1] || found[2] ? -1 : 1));
    }
    if (values.size) return values.size === 1 ? [...values][0] : null;
  }
  return null;
}

/** Text items of a page, joined to lines from top to bottom */
function toLines(items) {
  const lines = [];
  for (const { str, transform } of items.filter((i) => i.str?.trim()).sort((a, b) => b.transform[5] - a.transform[5])) {
    const last = lines.at(-1);
    if (last && last.y - transform[5] <= 3) last.parts.push([transform[4], str]);
    else lines.push({ y: transform[5], parts: [[transform[4], str]] });
  }
  return lines.map((l) => l.parts.sort((a, b) => a[0] - b[0]).map((p) => p[1]).join(" ").replace(/\s+/g, " ").trim());
}

/** Amount in cents; null if the PDF cannot be read or the amount is not clear */
export async function readInvoiceAmount(bytes) {
  // PDF.js takes over the buffer, so it gets a copy: the original is uploaded later
  const task = getDocument({ data: bytes.slice(), verbosity: 0, isEvalSupported: false });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let n = 1; n <= Math.min(pdf.numPages, 10); n++) pages.push(toLines((await (await pdf.getPage(n)).getTextContent()).items));
    return amountFromLines(pages);
  } catch {
    return null;
  } finally {
    await task.destroy().catch(() => {});
  }
}
