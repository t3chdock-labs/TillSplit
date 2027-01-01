/**
 * Testumgebung: echter TillSplit-Server mit eigener Wegwerf-Datenbank (embedded-postgres).
 * Eine KI wird nicht angefragt: statt der Claude-API antwortet ein kleiner Ersatz auf 127.0.0.1.
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";

const freierPort = () =>
  new Promise<number>((ok, fehler) => {
    const s = net.createServer().once("error", fehler).listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => ok(port));
    });
  });

/** Ersatz für die Claude-API: liest nur PDFs mit dem Text „KI-Test“, alles andere ist „kein Beleg“ */
const kiErsatz = () =>
  http.createServer(async (req, antwort) => {
    let roh = "";
    for await (const teil of req) roh += teil;
    const inhalt = [...roh.matchAll(/"data":"([^"]+)"/g)].map((m) => Buffer.from(m[1], "base64").toString("latin1")).join();
    const beleg = {
      ist_bon: inhalt.includes("KI-Test"), erstattung: false, bestellnummer: "999-9999999-9999999", haendler: "Muster", filiale: null, datum: "2026-11-03",
      uhrzeit: null, summe: 5, zahlart: null, zahlung: "unbekannt", karte_endziffern: null, positionen: [],
    };
    antwort.setHeader("content-type", "application/json");
    antwort.end(JSON.stringify({
      id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: JSON.stringify(beleg) }], usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });

export async function testserverStarten(oeffentlicheUrl?: string) {
  const arbeit = await fs.mkdtemp(path.join(os.tmpdir(), "tillsplit-test-"));
  const passwort = crypto.randomBytes(16).toString("hex");
  const [pgPort, port, kiPort] = [await freierPort(), await freierPort(), await freierPort()];
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(arbeit, "pg"), user: "tillsplit", password: passwort, port: pgPort, persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("tillsplit");
  const ki = kiErsatz().listen(kiPort, "127.0.0.1");
  const url = `postgres://tillsplit:${passwort}@127.0.0.1:${pgPort}/tillsplit`;
  const sql = postgres(url, { max: 2, onnotice: () => {} });
  const basis = `http://127.0.0.1:${port}`;
  let ausgabe = "";
  const server = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: url, DATA_DIR: path.join(arbeit, "daten"), ADMIN_EMAIL: "test@example.com", ADMIN_PASSWORD: passwort,
      TILLSPLIT_KEY: crypto.randomBytes(32).toString("hex"), ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${kiPort}`, AI_PROVIDER: "claude",
      ...(oeffentlicheUrl ? { PUBLIC_URL: oeffentlicheUrl } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => (ausgabe += d));
  server.stderr.on("data", (d) => (ausgabe += d));

  const stoppen = async () => {
    await sql.end({ timeout: 2 });
    if (server.exitCode == null) {
      server.kill();
      await new Promise((ok) => server.once("exit", ok));
    }
    ki.close();
    await pg.stop();
    await fs.rm(arbeit, { recursive: true, force: true });
  };
  try {
    for (let i = 0; ; i++) {
      if (await fetch(`${basis}/api/gesundheit`).then((r) => r.ok, () => false)) break;
      if (i > 120 || server.exitCode != null) throw new Error(`Server startet nicht:\n${ausgabe.slice(-3000)}`);
      await new Promise((ok) => setTimeout(ok, 250));
    }
    const an = await fetch(`${basis}/api/auth/anmelden`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "test@example.com", passwort }) });
    if (!an.ok) throw new Error(`Anmeldung: ${await an.text()}`);
    const cookie = an.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const mitSitzung = (pfad: string, methode = "GET", body?: unknown) =>
      fetch(basis + pfad, { method: methode, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const token = async (art: "import" | "lesen") => {
      const a = await mitSitzung("/api/api-tokens", "POST", { name: `Test ${art}`, art });
      if (!a.ok) throw new Error(`Token: ${await a.text()}`);
      return ((await a.json()) as { token: string }).token;
    };
    return { basis, sql, cookie, mitSitzung, token, stoppen };
  } catch (e) {
    await stoppen();
    throw e;
  }
}
