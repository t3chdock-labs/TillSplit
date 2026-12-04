/**
 * Claude-API-Schlüssel: in der Oberfläche hinterlegt (verschlüsselt in der Datenbank) oder als
 * Docker-Secret/Umgebungsvariable ANTHROPIC_API_KEY. Der Schlüssel aus der Oberfläche hat Vorrang.
 * Wirksam wird er über process.env.ANTHROPIC_API_KEY, das alle Claude-Aufrufe ohnehin lesen.
 */
import Anthropic from "@anthropic-ai/sdk";
import { einstellungLesen, einstellungSchreiben, sql } from "../db.js";
import { t } from "../i18n.js";
import { entschluesseln, verschluesseln } from "../sicherheit.js";
import { claudeClientZuruecksetzen } from "./claude.js";

const EINSTELLUNG = "claude_schluessel";
/** Schlüssel aus Secret/Umgebung beim Start – Rückfall, wenn der aus der Oberfläche entfernt wird */
const ausUmgebung = process.env.ANTHROPIC_API_KEY || null;

export type SchluesselStand = { quelle: "oberflaeche" | "umgebung" | null; ende: string | null };

const setzen = (schluessel: string | null) => {
  if (schluessel) process.env.ANTHROPIC_API_KEY = schluessel;
  else delete process.env.ANTHROPIC_API_KEY;
  claudeClientZuruecksetzen();
};

/** Beim Start: gespeicherten Schlüssel aus der Datenbank übernehmen */
export async function claudeSchluesselLaden(): Promise<void> {
  const gespeichert = entschluesseln(await einstellungLesen<string | null>(EINSTELLUNG, null));
  if (gespeichert) setzen(gespeichert);
}

export function claudeSchluesselStand(): SchluesselStand {
  const aktiv = process.env.ANTHROPIC_API_KEY || null;
  if (!aktiv) return { quelle: null, ende: null };
  return { quelle: aktiv === ausUmgebung ? "umgebung" : "oberflaeche", ende: aktiv.slice(-4) };
}

/** Schlüssel bei Anthropic prüfen – über die Modellliste, das kostet nichts */
export async function claudeSchluesselPruefen(schluessel: string): Promise<{ ok: boolean; text?: string }> {
  try {
    const client = new Anthropic({ apiKey: schluessel, maxRetries: 0, timeout: 15_000 });
    await client.models.list({ limit: 1 });
    return { ok: true };
  } catch (fehler) {
    if (fehler instanceof Anthropic.AuthenticationError) return { ok: false, text: t("Anthropic lehnt den Schlüssel ab") };
    if (fehler instanceof Anthropic.PermissionDeniedError) return { ok: false, text: t("Der Schlüssel hat keine Berechtigung für die API") };
    if (fehler instanceof Anthropic.APIConnectionError) return { ok: false, text: t("Anthropic ist gerade nicht erreichbar") };
    return { ok: false, text: (fehler as Error).message };
  }
}

/** Neuen Schlüssel speichern (vorher geprüft) */
export async function claudeSchluesselSpeichern(schluessel: string): Promise<void> {
  await einstellungSchreiben(EINSTELLUNG, verschluesseln(schluessel));
  setzen(schluessel);
}

/** Schlüssel aus der Oberfläche entfernen – danach gilt wieder der aus Secret/Umgebung (falls vorhanden) */
export async function claudeSchluesselEntfernen(): Promise<void> {
  await sql`delete from einstellungen where schluessel = ${EINSTELLUNG} and haushalt_id is null`;
  setzen(ausUmgebung);
}
