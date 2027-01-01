/** Sends the selected invoices to TillSplit, one after another. */
export const SOURCE = "amazon.de";
export const ACTUAL_MAX_AGE_DAYS = 60;

/** mode: "auto" (orders older than 60 days stay out of Actual) | "always" | "never" */
export function skipActual(mode, orderDate, today = new Date()) {
  if (mode !== "auto") return mode === "never";
  return today.getTime() - Date.parse(orderDate) > ACTUAL_MAX_AGE_DAYS * 86_400_000;
}

/** Only https addresses; returns the origin or null */
export function normalizeAddress(input) {
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

const options = (token) => ({ headers: { authorization: `Bearer ${token}`, "x-sprache": "de" }, credentials: "omit", redirect: "error", cache: "no-store" });

/** Check address and token; returns { ok, message } */
export async function testConnection({ address, token, fetch = globalThis.fetch }) {
  try {
    const response = await fetch(`${address}/api/v1/info`, { ...options(token), signal: AbortSignal.timeout(20_000) });
    if (response.status === 401) return { ok: false, message: "TillSplit lehnt den Zugang ab. Ist er richtig kopiert und nicht widerrufen?" };
    const info = await response.json();
    if (!response.ok) return { ok: false, message: info.fehler ?? `Fehler ${response.status}` };
    if (!info.rechte?.includes("belege_importieren")) {
      return { ok: false, message: "Dieser Zugang darf keine Belege importieren. Lege in TillSplit einen Zugang der Art „Nur Belege importieren“ an. Fehlt diese Auswahl dort, ist deine TillSplit-Version noch zu alt. Der Probelauf geht auch ohne Verbindung." };
    }
    return { ok: true, message: `Verbunden mit TillSplit ${info.version}, Haushalt „${info.haushalt}“.` };
  } catch {
    return { ok: false, message: "TillSplit ist unter dieser Adresse nicht erreichbar." };
  }
}

async function send(invoice, { address, token, actualMode, fetch, today }) {
  const form = new FormData();
  const fields = {
    quelle: SOURCE,
    bestellnummer: invoice.orderId,
    bestelldatum: invoice.date,
    verkaeufer: invoice.seller,
    bestellung_cent: invoice.totalCents,
    bereich: invoice.area,
    beleg_kennung: invoice.documentId,
    ohne_actual: skipActual(actualMode, invoice.date, today),
  };
  for (const [name, value] of Object.entries(fields)) if (value != null) form.append(name, String(value));
  form.append("datei", new Blob([invoice.bytes], { type: "application/pdf" }), invoice.fileName);
  return fetch(`${address}/api/v1/belege`, { method: "POST", body: form, ...options(token), signal: AbortSignal.timeout(60_000) });
}

/**
 * Returns one entry per invoice: { invoice, status: "imported" | "skipped" | "error", message }.
 * If TillSplit rejects the token, the remaining invoices are not tried.
 */
export async function upload(invoices, { address, token, actualMode, onProgress = () => {}, fetch = globalThis.fetch, wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), today = new Date(), signal }) {
  const results = [];
  let stopped = null;
  for (const [i, invoice] of invoices.entries()) {
    if (signal?.aborted) stopped ??= "Abgebrochen – nicht hochgeladen";
    if (stopped) {
      results.push({ invoice, status: "error", message: stopped });
      continue;
    }
    onProgress(i + 1, invoices.length);
    try {
      let response = await send(invoice, { address, token, actualMode, fetch, today });
      if (response.status === 429) {
        await wait(61_000);
        response = await send(invoice, { address, token, actualMode, fetch, today });
      }
      const answer = await response.json().catch(() => ({}));
      if (response.ok && answer.ergebnis === "neu") results.push({ invoice, status: "imported", message: "" });
      else if (response.ok && answer.ergebnis === "vorhanden") {
        results.push({ invoice, status: "skipped", message: answer.geloescht ? "früher importiert und in TillSplit gelöscht" : "schon in TillSplit vorhanden" });
      } else {
        const message = answer.fehler ?? `Unerwartete Antwort (${response.status})`;
        results.push({ invoice, status: "error", message });
        if ([401, 403, 404, 405].includes(response.status)) stopped = `Nicht versucht: ${message}`;
      }
    } catch {
      results.push({ invoice, status: "error", message: "TillSplit nicht erreichbar" });
    }
  }
  return results;
}
