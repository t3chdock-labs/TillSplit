import { collect } from "./collector.js";
import { readInvoiceAmount } from "./invoice-amount.js";
import { normalizeAddress, testConnection, upload } from "./uploader.js";
import { WorkTab } from "./work-tab.js";

const $ = (id) => document.getElementById(id);
const store = chrome.storage.local;
const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });
/** 3 to 6 seconds between two requests to Amazon */
const amazonPause = (signal) => sleep(3000 + Math.random() * 3000, signal);

const FATAL = {
  layout: "Die Bestellübersicht sieht anders aus als erwartet. Amazon hat die Seite vermutlich geändert, die Erweiterung muss angepasst werden (src/selectors.js).",
  "no-menus": "Es gibt Bestellungen, aber bei keiner wurde ein Rechnungsmenü gefunden. Amazon hat die Seite vermutlich geändert (src/selectors.js).",
  "tab-closed": "Der Amazon-Tab wurde geschlossen. Das Sammeln wurde beendet.",
  timeout: "Amazon hat nicht rechtzeitig geantwortet. Das Sammeln wurde beendet.",
  cancelled: "Abgebrochen.",
  unexpected: "Unerwarteter Fehler. Das Sammeln wurde beendet.",
};
const BLOCK = {
  signin: "Amazon verlangt eine Anmeldung. Melde dich im Amazon-Tab selbst an und klicke danach auf „Erledigt, weiter“.",
  captcha: "Amazon zeigt eine Sicherheitsabfrage. Löse sie im Amazon-Tab selbst und klicke danach auf „Erledigt, weiter“.",
  throttled: "Amazon nimmt gerade keine weiteren Anfragen an. Warte am besten einige Minuten und klicke dann auf „Erledigt, weiter“.",
};
const ERRORS = {
  layout: "Rechnungsmenü nicht erkannt",
  network: "Amazon nicht erreichbar oder Weiterleitung zu einer anderen Adresse",
  format: "Antwort war kein PDF",
  size: "PDF ist größer als 25 MB",
  address: "unerwartete Adresse, nicht abgerufen",
};
const REASONS = { "no-menu": "kein Rechnungsmenü", "not-offered": "Amazon bietet kein PDF an" };

const euro = (cents) => (cents == null ? "–" : (cents / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" }));
const day = (iso) => iso.split("-").reverse().join(".");
const localIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Build elements without innerHTML: texts come from web pages */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
const orderLink = (o) => el("a", { href: o.orderUrl, target: "_blank", rel: "noreferrer", textContent: o.orderId });

function showMessage(text) {
  $("message").textContent = text ?? "";
  $("message").hidden = !text;
}

let run = null; // { controller, tab } while collecting or uploading
let collected = null;
let rows = []; // { invoice, checkbox, area }

// ---------- connection ----------

async function connection() {
  const { address, token } = await store.get(["address", "token"]);
  return address && token ? { address, token } : null;
}

async function showConnection() {
  const c = await connection();
  $("connection").textContent = c ? `– ${new URL(c.address).host}` : "– noch nicht eingerichtet";
  $("address").value = c?.address ?? $("address").value;
  $("token").value = "";
  $("token").placeholder = c ? "gespeichert (zum Ändern neu eingeben)" : "ts_…";
  $("settings").open = !c;
}

$("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const result = $("settings-result");
  const address = normalizeAddress($("address").value);
  if (!address) return void (result.textContent = "Bitte eine Adresse mit https:// angeben.");
  // must come first: the browser only asks directly after the click
  const granted = await chrome.permissions.request({ origins: [`${address}/*`] });
  if (!granted) return void (result.textContent = "Ohne Zugriff auf diese Adresse kann die Erweiterung nichts hochladen.");
  const old = await store.get(["address", "token"]);
  // a stored token is only ever sent to the address it was entered for
  const token = $("token").value.trim() || (old.address === address ? old.token : "");
  if (!token) return void (result.textContent = "Bitte den Zugang aus TillSplit einfügen.");
  result.textContent = "Wird geprüft …";
  const check = await testConnection({ address, token });
  if (check.ok) {
    await store.set({ address, token });
    if (old.address && old.address !== address) await chrome.permissions.remove({ origins: [`${old.address}/*`] });
    await showConnection();
  }
  result.textContent = check.message;
});

$("forget").addEventListener("click", async () => {
  const { address } = await store.get("address");
  await store.remove(["address", "token"]);
  if (address) await chrome.permissions.remove({ origins: [`${address}/*`] });
  $("address").value = "";
  await showConnection();
  $("settings-result").textContent = "Entfernt. Widerrufe den Zugang zusätzlich in TillSplit, wenn du ihn nicht mehr brauchst.";
});

// ---------- collecting ----------

function waitForUser(kind, signal) {
  $("attention-text").textContent = BLOCK[kind];
  $("attention").hidden = false;
  return new Promise((resolve) => {
    const done = () => {
      $("attention").hidden = true;
      resolve();
    };
    $("resume").onclick = done;
    signal.addEventListener("abort", done, { once: true });
  });
}

function setBusy(busy) {
  for (const b of document.querySelectorAll("#start button, #settings-form button, #upload")) b.disabled = busy;
  $("progress").hidden = !busy;
}

$("start").addEventListener("submit", async (event) => {
  event.preventDefault();
  const [from, to] = [$("from").value, $("to").value];
  if (from > to) return showMessage("Das Startdatum liegt nach dem Enddatum.");
  showMessage(null);
  $("review").hidden = $("report").hidden = true;
  $("progress-title").textContent = "Rechnungen werden gesammelt";
  $("progress-text").textContent = "Bestellübersicht wird geöffnet …";
  $("progress-bar").removeAttribute("value");
  const controller = new AbortController();
  const tab = new WorkTab();
  run = { controller, tab };
  setBusy(true);
  try {
    collected = await collect({
      from, to, tab, signal: controller.signal,
      pause: () => amazonPause(controller.signal),
      waitForUser: (kind) => waitForUser(kind, controller.signal),
      onProgress: (p) => {
        $("progress-text").textContent = p.phase === "history" ? `Bestellübersicht: ${p.orders} Bestellungen im Zeitraum` : `Bestellung ${p.order} von ${p.orders} · ${p.documents} Rechnungen geladen`;
        if (p.phase === "invoices") Object.assign($("progress-bar"), { max: p.orders, value: p.order - 1 });
      },
    });
    $("progress-text").textContent = "Beträge werden aus den PDFs gelesen …";
    for (const invoice of collected.invoices) invoice.amountCents = await readInvoiceAmount(invoice.bytes);
  } finally {
    await tab.close();
    run = null;
    setBusy(false);
  }
  showReview();
});

$("cancel").addEventListener("click", () => run?.controller.abort());
$("show-tab").addEventListener("click", () => run?.tab?.show());

// ---------- selection ----------

function updateSelection() {
  let selected = 0;
  for (const r of rows) {
    r.row.classList.toggle("off", !r.checkbox.checked);
    if (r.checkbox.checked) selected++;
  }
  $("upload").textContent = $("dry-run").checked ? `Probelauf abschließen (${selected})` : `${selected} hochladen`;
  $("upload").disabled = rows.length > 0 && selected === 0;
}

function showReview() {
  const c = collected;
  const messages = [];
  if (c.fatal) messages.push(FATAL[c.fatal]);
  if (c.fatal && c.orderCount) messages.push("Unten steht nur, was bis dahin gefunden wurde.");
  for (const w of c.warnings) messages.push(`${w.year}: Amazon nennt ${w.announced} Bestellungen, gelesen wurden ${w.found}. Die Liste kann unvollständig sein.`);
  showMessage(messages.join(" ") || null);
  if (c.fatal && !c.orderCount) return;

  $("summary").textContent = c.orderCount
    ? `${c.orderCount} Bestellungen im Zeitraum, ${c.invoices.length} Rechnungen und Gutschriften, ${c.withoutInvoice.length} Bestellungen ohne Rechnung, ${c.errors.length} Fehler.${c.duplicates ? ` ${c.duplicates} doppelt verlinkte ${c.duplicates === 1 ? "Rechnung" : "Rechnungen"} zusammengefasst.` : ""}`
    : "Im gewählten Zeitraum gibt es keine Bestellungen.";
  rows = c.invoices.map((invoice) => {
    const checkbox = el("input", { type: "checkbox", checked: true, ariaLabel: `${invoice.label} zu ${invoice.orderId} auswählen`, onchange: updateSelection });
    const area = el("select", { ariaLabel: `Bereich für ${invoice.orderId}` }, el("option", { value: "privat", textContent: "Privat" }), el("option", { value: "gewerbe", textContent: "Gewerbe" }));
    const open = el("a", { href: "#", textContent: invoice.label, title: "PDF ansehen", onclick: (e) => (e.preventDefault(), openPdf(invoice)) });
    const row = el("tr", {},
      el("td", {}, checkbox), el("td", { textContent: day(invoice.date) }), el("td", { className: "nowrap" }, orderLink(invoice)),
      el("td", { textContent: invoice.seller ?? "nicht angegeben" }), el("td", {}, open, invoice.creditNote ? el("span", { className: "tag", textContent: "Gutschrift" }) : null),
      el("td", { className: "num" }, invoice.amountCents == null ? "nicht erkannt" : euro(invoice.amountCents),
        invoice.totalCents == null || invoice.totalCents === invoice.amountCents ? null : el("div", { className: "muted", textContent: `Bestellung: ${euro(invoice.totalCents)}` })),
      el("td", {}, area));
    return { invoice, checkbox, area, row };
  });
  $("invoices").replaceChildren(...rows.map((r) => r.row));
  $("review").hidden = false;
  updateSelection();
}

function openPdf(invoice) {
  const url = URL.createObjectURL(new Blob([invoice.bytes], { type: "application/pdf" }));
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const selectAll = (checked) => {
  for (const r of rows) r.checkbox.checked = checked;
  updateSelection();
};
$("select-all").addEventListener("click", () => selectAll(true));
$("select-none").addEventListener("click", () => selectAll(false));
$("area-all").addEventListener("change", (e) => {
  if (e.target.value) for (const r of rows) r.area.value = e.target.value;
  e.target.value = "";
});
$("dry-run").addEventListener("change", updateSelection);

// ---------- upload and report ----------

$("upload").addEventListener("click", async () => {
  const chosen = rows.filter((r) => r.checkbox.checked).map((r) => ({ ...r.invoice, area: r.area.value }));
  const unselected = rows.filter((r) => !r.checkbox.checked).map((r) => ({ invoice: r.invoice, status: "skipped", message: "nicht ausgewählt" }));
  if ($("dry-run").checked) return showReport([...chosen.map((invoice) => ({ invoice, status: "imported", message: invoice.area === "gewerbe" ? "Gewerbe" : "Privat" })), ...unselected], true);

  const c = await connection();
  if (!c) {
    $("settings").open = true;
    return showMessage("Richte zuerst die Verbindung zu TillSplit ein.");
  }
  const controller = new AbortController();
  run = { controller };
  $("progress-title").textContent = "Rechnungen werden hochgeladen";
  setBusy(true);
  try {
    const results = await upload(chosen, {
      ...c, actualMode: $("actual-mode").value, signal: controller.signal,
      onProgress: (n, total) => {
        $("progress-text").textContent = `${n} von ${total}`;
        Object.assign($("progress-bar"), { max: total, value: n - 1 });
      },
    });
    showReport([...results, ...unselected], false);
  } finally {
    run = null;
    setBusy(false);
  }
});

function showReport(results, dryRun) {
  const by = (status) => results.filter((r) => r.status === status);
  const invoiceItem = (r) => el("li", {}, `${day(r.invoice.date)} · `, orderLink(r.invoice), ` · ${r.invoice.label}${r.message ? ` – ${r.message}` : ""}`);
  const orderItem = (o, note) => el("li", {}, `${day(o.date)} · `, orderLink(o), `${o.totalCents == null ? "" : ` · ${euro(o.totalCents)}`} – ${note}`);
  const groups = [
    [dryRun ? "Würden importiert" : "Importiert", by("imported").map(invoiceItem)],
    ["Übersprungen", by("skipped").map(invoiceItem)],
    ["Ohne Rechnung", collected.withoutInvoice.map((o) => orderItem(o, REASONS[o.reason]))],
    ["Fehler", [...by("error").map(invoiceItem), ...collected.errors.map((e) => orderItem(e, `${e.label ? `${e.label}: ` : ""}${ERRORS[e.code] ?? `Amazon meldet ${e.code}`}`))]],
  ];
  $("counts").replaceChildren(...groups.map(([title, items]) => el("div", {}, el("b", { textContent: items.length }), title)));
  $("lists").replaceChildren(
    ...(dryRun ? [el("p", { textContent: "Probelauf: Es wurde nichts hochgeladen." })] : []),
    ...groups.filter(([, items]) => items.length).map(([title, items]) => el("section", {}, el("h3", { textContent: title }), el("ul", {}, ...items))),
  );
  $("report").hidden = false;
  $("report").scrollIntoView({ behavior: "smooth" });
}

// ---------- start ----------

// closing the page would lose the collected PDFs
window.addEventListener("beforeunload", (e) => run && e.preventDefault());
const now = new Date();
$("from").value = localIso(new Date(now.getFullYear(), now.getMonth() - 1, 1));
$("to").value = localIso(new Date(now.getFullYear(), now.getMonth(), 0));
$("from").max = $("to").max = localIso(now);
await showConnection();
