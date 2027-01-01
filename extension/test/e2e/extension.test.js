/**
 * The real extension in a real Chrome with a throwaway profile, against an invented Amazon and a real
 * TillSplit test server. Host rules block every other address, so amazon.de itself is never contacted.
 * Needs an installed Chrome (or CHROME_PATH) and `npm ci` in ../server.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import * as F from "../fixtures/pages.js";

const root = path.resolve(import.meta.dirname, "../..");
const CHROME = process.env.CHROME_PATH ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome");
const SHOTS = process.env.SCREENSHOT_DIR;
let dir, tillsplit, info, context, app, amazon, proxy;
const amazonLog = [];
let state = {};
// two invoices of one order with their own amounts; the other PDFs are not readable on purpose
const AMOUNTS = {
  [F.uuid(51)]: F.textPdf([["Rechnung 4711", "Rechnungsbetrag 11,99 EUR"]]),
  [F.uuid(52)]: F.textPdf([["Zahlbetrag 11,99 EUR"], ["Rechnungsnummer XX-0815", "Zahlbetrag 14,99 EUR"]]),
};

function amazonAnswer(req, res) {
  const url = new URL(req.url, "https://www.amazon.de");
  if (url.pathname === "/favicon.ico") return res.writeHead(404).end();
  amazonLog.push({ method: req.method, path: url.pathname, cookie: req.headers.cookie ?? "" });
  const html = (body, status = 200) => res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
  const id = url.searchParams.get("orderId") ?? url.searchParams.get("orderID");
  if (url.pathname === "/ap/signin") {
    // stands for the user signing in by hand
    state.signedIn = true;
    return html(F.signIn);
  }
  if (!state.signedIn) return res.writeHead(302, { location: "/ap/signin" }).end();
  if (url.pathname === "/your-orders/orders") {
    res.setHeader("set-cookie", "session-test=1; Secure; HttpOnly; SameSite=Lax; Path=/");
    return html(state.orders ?? (url.searchParams.get("startIndex") === "0" ? F.page1 : F.page2));
  }
  if (url.pathname === "/your-orders/invoice/popover") return html(F.MENUS[id]);
  if (url.pathname === "/your-orders/order-details") return html(F.details(F.SELLERS[id]));
  if (url.pathname.startsWith("/documents/download/")) {
    if (state.captchaOnce) {
      state.captchaOnce = false;
      return html(F.captcha);
    }
    return res.writeHead(200, { "content-type": "application/pdf" }).end(AMOUNTS[url.pathname.slice(20, 56)] ?? F.pdf(url.pathname));
  }
  return html("?", 404);
}

const listen = (server) => new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server.address().port)));

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "tillsplit-e2e-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=test", "-keyout", `${dir}/key.pem`, "-out", `${dir}/cert.pem`], { stdio: "ignore" });
  const tls = { key: await fs.readFile(`${dir}/key.pem`), cert: await fs.readFile(`${dir}/cert.pem`) };

  tillsplit = spawn(process.execPath, ["--import", "tsx", "test/testserver-cli.ts", "https://tillsplit.test"], { cwd: path.resolve(root, "../server"), stdio: ["pipe", "pipe", "inherit"] });
  info = await new Promise((resolve, reject) => {
    let out = "";
    tillsplit.stdout.on("data", (d) => {
      out += d;
      const line = out.split("\n").find((l) => l.startsWith('{"basis"'));
      if (line) resolve(JSON.parse(line));
    });
    tillsplit.once("exit", () => reject(new Error(`test server: ${out}`)));
  });
  proxy = https.createServer(tls, (req, res) => {
    const forward = http.request(info.basis + req.url, { method: req.method, headers: req.headers }, (r) => (res.writeHead(r.statusCode, r.headers), r.pipe(res)));
    req.pipe(forward);
  });
  amazon = https.createServer(tls, amazonAnswer);
  const [amazonPort, proxyPort] = [await listen(amazon), await listen(proxy)];

  // copy of the extension: access to the test address granted up front (no prompt to click), short pauses
  await fs.cp(root, `${dir}/ext`, { recursive: true, filter: (p) => !/node_modules|\/test(\/|$)/.test(p.slice(root.length)) });
  const manifest = JSON.parse(await fs.readFile(`${dir}/ext/manifest.json`, "utf8"));
  manifest.host_permissions.push("https://tillsplit.test/*");
  await fs.writeFile(`${dir}/ext/manifest.json`, JSON.stringify(manifest));
  const source = await fs.readFile(`${dir}/ext/src/app.js`, "utf8");
  const quick = source.replace("3000 + Math.random() * 3000", "20");
  assert.notEqual(quick, source);
  await fs.writeFile(`${dir}/ext/src/app.js`, quick);

  context = await chromium.launchPersistentContext(`${dir}/profile`, {
    executablePath: CHROME, headless: true, ignoreHTTPSErrors: true, viewport: { width: 1100, height: 900 }, locale: "de-DE",
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging", "--ignore-certificate-errors", `--host-resolver-rules=MAP www.amazon.de:443 127.0.0.1:${amazonPort}, MAP tillsplit.test:443 127.0.0.1:${proxyPort}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send("Extensions.loadUnpacked", { path: `${dir}/ext` });
  app = await context.newPage();
  app.setDefaultTimeout(15_000);
  await app.goto(`chrome-extension://${id}/src/app.html`);
}, { timeout: 90_000 });

after(async () => {
  await context?.close();
  amazon?.close();
  proxy?.close();
  if (tillsplit && tillsplit.exitCode == null) {
    tillsplit.stdin.end();
    await new Promise((ok) => tillsplit.once("exit", ok));
  }
  await fs.rm(dir, { recursive: true, force: true });
});

const shot = (name) => SHOTS && app.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const counts = async () => (await app.locator("#counts").innerText()).replace(/\s+/g, " ");
async function collectNovember() {
  await app.fill("#from", "2026-11-01");
  await app.fill("#to", "2026-11-30");
  await app.click("#start button");
}
const receipts = async () => (await (await fetch(`${info.basis}/api/bons`, { headers: { cookie: info.cookie } })).json()).bons;

test("connection: a read-only token is refused, an import token accepted", async () => {
  await app.fill("#address", "https://tillsplit.test");
  await app.fill("#token", info.leseToken);
  await app.click("#settings-form button.primary");
  await app.waitForFunction(() => /darf keine Belege importieren/.test(document.querySelector("#settings-result").textContent));
  await app.fill("#token", info.importToken);
  await app.click("#settings-form button.primary");
  await app.waitForFunction(() => /Verbunden/.test(document.querySelector("#settings-result").textContent));
  assert.equal(await app.inputValue("#token"), "");
});

test("sign-in and captcha stop the run until the user continues", async () => {
  state = { signedIn: false, captchaOnce: true };
  await collectNovember();
  await app.waitForSelector("#attention:not([hidden])");
  assert.match(await app.innerText("#attention-text"), /Anmeldung/);
  await shot("1-anmeldung");
  await app.click("#resume");
  await app.waitForFunction(() => /Sicherheitsabfrage/.test(document.querySelector("#attention:not([hidden])")?.textContent ?? ""));
  await app.click("#resume");
  await app.waitForSelector("#review:not([hidden])");
  assert.match(await app.innerText("#summary"), /4 Bestellungen im Zeitraum, 4 Rechnungen und Gutschriften, 2 Bestellungen ohne Rechnung, 0 Fehler/);
  assert.equal(await app.locator("#message").isVisible(), false);
  assert.deepEqual(await app.locator("#invoices select").evaluateAll((s) => s.map((x) => x.value)), Array(4).fill("privat"));
  assert.equal(context.pages().filter((p) => p.url().includes("amazon")).length, 0, "work tab is closed");
  const amounts = await app.locator("#invoices td.num").allInnerTexts();
  assert.deepEqual(amounts.map((t) => t.replace(/\s+/g, " ")), ["11,99 € Bestellung: 1.234,56 €", "14,99 € Bestellung: 1.234,56 €", "nicht erkannt Bestellung: 1.234,56 €", "nicht erkannt Bestellung: 20,00 €"]);
  await shot("2-auswahl");
});

test("dry run uploads nothing", async () => {
  assert.equal(await app.isChecked("#dry-run"), true);
  await app.click("#upload");
  await app.waitForSelector("#report:not([hidden])");
  assert.equal(await counts(), "4 Würden importiert 0 Übersprungen 2 Ohne Rechnung 0 Fehler");
  assert.equal((await receipts()).length, 0);
});

test("upload with deselected and business invoices, then report", async () => {
  await app.uncheck("#dry-run");
  await app.locator("#invoices input[type=checkbox]").nth(1).uncheck();
  await app.locator("#invoices select").nth(0).selectOption("gewerbe");
  await app.click("#upload");
  await app.waitForFunction(() => /3\s*Importiert/.test(document.querySelector("#counts").innerText));
  assert.equal(await counts(), "3 Importiert 1 Übersprungen 2 Ohne Rechnung 0 Fehler");
  assert.equal(await app.locator(`#lists a[href*='${F.ID(3)}']`).count(), 1);
  assert.deepEqual((await receipts()).map((b) => b.bereich).sort(), ["gewerbe", "privat", "privat"]);
  await shot("3-ergebnis");
});

test("a second run imports only what is missing", async () => {
  await collectNovember();
  await app.waitForFunction(() => !document.querySelector("#review").hidden && document.querySelector("#progress").hidden);
  await app.click("#upload");
  await app.waitForFunction(() => /3\s*Übersprungen/.test(document.querySelector("#counts").innerText));
  assert.equal(await counts(), "1 Importiert 3 Übersprungen 2 Ohne Rechnung 0 Fehler");
  assert.equal((await receipts()).length, 4);
});

test("changed Amazon page: clear error instead of 0 invoices", async () => {
  state = { signedIn: true, orders: F.changedLayout };
  await collectNovember();
  await app.waitForSelector("#message:not([hidden])");
  assert.match(await app.innerText("#message"), /Amazon hat die Seite vermutlich geändert/);
  assert.equal(await app.locator("#review").isVisible(), false);
  await shot("4-fehler");
});

test("Amazon only saw GET requests to known pages; nothing of it is stored", async () => {
  const known = /^\/(ap\/signin|your-orders\/(orders|order-details|invoice\/popover)|documents\/download\/[0-9a-f-]+\/invoice\.pdf)$/;
  assert.deepEqual(amazonLog.filter((r) => r.method !== "GET" || !known.test(r.path)), []);
  // the existing session is used …
  assert.ok(amazonLog.some((r) => r.path.startsWith("/documents/") && r.cookie.includes("session-test=1")));
  // … but only address and token of TillSplit are stored
  assert.deepEqual(Object.keys(await app.evaluate(() => chrome.storage.local.get())).sort(), ["address", "token"]);
});
