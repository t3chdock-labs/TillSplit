import crypto from "node:crypto";
import { config } from "./config.js";
import { ablageVon, absoluterPfad, dateiartErkennen, dateiSchreiben, fuerAblageAufbereiten, mimeVon, sha256 } from "./dateien.js";
import { sql } from "./db.js";
import { t } from "./i18n.js";
import { einreihen } from "./verarbeitung.js";

export type Bereich = "privat" | "gewerbe";
export type Vorgabe = { zahlung?: "bar" | "karte"; konto?: string; bereich?: Bereich; bestellnummer?: string };

/** Eine hochgeladene Datei als Bon anlegen; Dubletten (gleicher Inhalt im selben Haushalt) werden erkannt. */
export async function bonAnlegen(haushaltId: number, benutzerId: number, puffer: Buffer, dateiname: string | undefined, vorgabe: Vorgabe = {}): Promise<{ id: number; doppelt: boolean }> {
  const art = dateiartErkennen(puffer);
  if (!art) throw new Error(t("{datei}: Dateityp wird nicht unterstützt (Foto, Screenshot oder PDF)", { datei: dateiname ?? t("Datei") }));

  const hash = sha256(puffer);
  const [vorhanden] = await sql<{ id: number }[]>`select id from bons where haushalt_id = ${haushaltId} and datei_sha256 = ${hash}`;
  if (vorhanden) return { id: vorhanden.id, doppelt: true };

  const aufbereitet = await fuerAblageAufbereiten(puffer, art);
  // ist Verschlüsselung eingeschaltet, liegt die Datei schon im Eingang verschlüsselt
  const { verschluesseln } = await ablageVon(haushaltId);
  const relativ = `eingang/${crypto.randomUUID()}.${aufbereitet.art === "pdf" ? "pdf" : "jpg"}${verschluesseln ? ".enc" : ""}`;
  await dateiSchreiben(absoluterPfad(relativ, config.eingangVerzeichnis), aufbereitet.puffer, verschluesseln);

  const [bon] = await sql<{ id: number }[]>`
    insert into bons (haushalt_id, hochgeladen_von, verschluesselt, datei_pfad, datei_mime, datei_sha256, datei_name, zahlung, zahlung_quelle,
                      actual_konto_id, konto_quelle, bereich, bestellnummer)
    values (${haushaltId}, ${benutzerId}, ${verschluesseln}, ${relativ}, ${mimeVon[aufbereitet.art]}, ${hash}, ${(dateiname ?? "").slice(0, 200) || null},
            ${vorgabe.zahlung ?? "unbekannt"}, ${vorgabe.zahlung ? "hand" : "ki"},
            ${vorgabe.konto ?? null}, ${vorgabe.konto ? "hand" : null}, ${vorgabe.bereich ?? "privat"}, ${vorgabe.bestellnummer ?? null}) returning id`;
  einreihen(bon.id);
  return { id: bon.id, doppelt: false };
}
