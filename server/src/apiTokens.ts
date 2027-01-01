/**
 * API-Tokens für Fremd-Apps, nur für /api/v1/…: Art „lesen“ (z. B. ein Fahrtenbuch) oder „import“ (nur Belege hochladen).
 * Ein Token gehört zu Benutzer + Haushalt und hat höchstens dessen Rechte bons_sehen
 * (und finanzen_sehen, wenn beim Anlegen gewählt). Cookies gelten für /api/v1/ nie, Tokens nirgends sonst.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import QRCode from "qrcode";
import { config } from "./config.js";
import { httpFehler, protokollieren, zugriff, type Rechte } from "./auth.js";
import { sql } from "./db.js";
import { t } from "./i18n.js";
import { sha256, zufall } from "./sicherheit.js";

/** Erkennbarer Anfang jedes Tokens (hilft auch Secret-Scannern) */
const PRAEFIX = "ts_";
/** Höchstens so viele aktive Tokens je Benutzer */
const MAX_TOKENS = 20;

/** lesen = nur GET; import = nur Belege hochladen, sieht keine Bons und keine Finanzen */
export type TokenArt = "lesen" | "import";
export type TokenNutzer = { id: number; email: string; name: string; haushaltId: number; rechte: Rechte; tokenId: number; art: TokenArt };

/** Bearer-Token prüfen; liefert den Nutzer mit den (eingeschränkten) Rechten des Tokens oder null */
export async function tokenAnmelden(req: FastifyRequest): Promise<TokenNutzer | null> {
  const kopf = req.headers.authorization ?? "";
  const treffer = /^Bearer\s+(ts_[A-Za-z0-9_-]{20,100})$/.exec(kopf.trim());
  if (!treffer) return null;
  const [z] = await sql<{
    id: number; benutzer_id: number; haushalt_id: number; finanzen: boolean; art: TokenArt; zuletzt_am: Date | null;
    email: string; name: string; bons_sehen: boolean; finanzen_sehen: boolean;
  }[]>`
    select a.id, a.benutzer_id, a.haushalt_id, a.finanzen, a.art, a.zuletzt_am, b.email, b.name, m.bons_sehen, m.finanzen_sehen
      from api_tokens a
      join benutzer b on b.id = a.benutzer_id and b.aktiv
      -- nur solange der Benutzer Mitglied des Haushalts ist (auch Admins brauchen hier eine Mitgliedschaft)
      join mitglieder m on m.benutzer_id = a.benutzer_id and m.haushalt_id = a.haushalt_id
     where a.token_hash = ${sha256(treffer[1])} and a.widerrufen_am is null`;
  // hochladen darf jedes Mitglied, lesen nur mit „Bons sehen“
  if (!z || (z.art === "lesen" && !z.bons_sehen)) return null;
  const lesen = z.art === "lesen";

  // zuletzt benutzt höchstens alle 5 Minuten schreiben; ins Protokoll höchstens stündlich
  const alter = z.zuletzt_am ? Date.now() - z.zuletzt_am.getTime() : Infinity;
  if (alter > 5 * 60_000) {
    await sql`update api_tokens set zuletzt_am = now(), zuletzt_ip = ${req.ip} where id = ${z.id}`;
  }
  const nutzer: TokenNutzer = {
    id: z.benutzer_id,
    email: z.email,
    name: z.name,
    haushaltId: z.haushalt_id,
    rechte: { bons_sehen: lesen, bons_bearbeiten: false, finanzen_sehen: lesen && z.finanzen && z.finanzen_sehen, verwalten: false },
    tokenId: z.id,
    art: z.art,
  };
  if (alter > 60 * 60_000) {
    await sql`
      insert into protokoll (benutzer_id, haushalt_id, aktion, details, ip)
      values (${z.benutzer_id}, ${z.haushalt_id}, 'api_zugriff', ${sql.json({ token: z.id, pfad: req.url.split("?")[0] })}, ${req.ip})`;
  }
  return nutzer;
}

/** Verwaltung der eigenen Tokens (mit normaler Anmeldung) */
export async function apiTokenRouten(app: FastifyInstance) {
  app.get("/api/api-tokens", async (req) => {
    zugriff(req, "bons_sehen");
    const n = req.nutzer!;
    return sql`
      select a.id, a.name, a.anfang, a.finanzen, a.art, h.name as haushalt, a.haushalt_id = ${n.haushaltId} as dieser_haushalt,
             a.erstellt_am, a.zuletzt_am, a.zuletzt_ip
        from api_tokens a join haushalte h on h.id = a.haushalt_id
       where a.benutzer_id = ${n.id} and a.widerrufen_am is null
       order by a.erstellt_am desc`;
  });

  app.post<{ Body: { name?: string; finanzen?: boolean; art?: string } }>(
    "/api/api-tokens",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req) => {
      const h = zugriff(req, "bons_sehen");
      const n = req.nutzer!;
      const name = String(req.body?.name ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
      if (!name) throw httpFehler(400, t("Bitte einen Namen angeben (z. B. das Gerät oder die App)"));
      const art: TokenArt = req.body?.art === "import" ? "import" : "lesen";
      const finanzen = art === "lesen" && req.body?.finanzen === true;
      if (finanzen && !n.rechte?.finanzen_sehen) throw httpFehler(403, t("Dafür fehlt dir die Berechtigung"));
      const [{ anzahl }] = await sql<{ anzahl: number }[]>`
        select count(*)::int as anzahl from api_tokens where benutzer_id = ${n.id} and widerrufen_am is null`;
      if (anzahl >= MAX_TOKENS) throw httpFehler(400, t("Höchstens {n} API-Zugänge – bitte zuerst einen widerrufen", { n: MAX_TOKENS }));
      const token = PRAEFIX + zufall(32);
      const [neu] = await sql<{ id: number }[]>`
        insert into api_tokens (benutzer_id, haushalt_id, name, token_hash, anfang, finanzen, art)
        values (${n.id}, ${h}, ${name}, ${sha256(token)}, ${token.slice(0, 7)}, ${finanzen}, ${art}) returning id`;
      await protokollieren(req, "api_token_angelegt", { token: neu.id, name, finanzen, art });
      // QR-Code für die App: Adresse und Token, damit nichts abgetippt werden muss
      const url = (config.oeffentlicheUrl ?? `${req.protocol}://${req.host}`).replace(/\/+$/, "");
      const qr = await QRCode.toDataURL(JSON.stringify({ typ: "tillsplit-api", url, token }), { margin: 1, width: 240 });
      // der Token selbst wird nur hier ein einziges Mal herausgegeben
      return { id: neu.id, token, url, qr };
    },
  );

  app.delete<{ Params: { id: string } }>("/api/api-tokens/:id", async (req) => {
    const n = req.nutzer;
    if (!n) throw httpFehler(401, "Nicht angemeldet");
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw httpFehler(400, "Ungültige ID");
    const [w] = await sql`
      update api_tokens set widerrufen_am = now() where id = ${id} and benutzer_id = ${n.id} and widerrufen_am is null returning id`;
    if (!w) throw httpFehler(404, t("API-Zugang nicht gefunden"));
    await protokollieren(req, "api_token_widerrufen", { token: id });
    return { ok: true };
  });
}
