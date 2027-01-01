import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const ausfuehren = promisify(execFile);

const RECHNUNGSNUMMER = /Rechnungs-?\s?(?:nummer|nr\b)/i;
/** „Rechnung“ als eigenes Wort – nicht „Rechnungsadresse“. Übersichten heißen bei Amazon „Quittung“ oder haben keinen Titel. */
const BELEGWORT = /(?<!\p{L})(?:Rechnung|Gutschrift|Rechnungskorrektur|Invoice)(?!\p{L})/iu;
const BESTELLNUMMER = /\b(?:\d{3}|D\d{2})-\d{7}-\d{7}\b/;
const GESAMTBETRAG = /(?:Zahlbetrag|Gesamtpreis|Gesamtbetrag|Gesamtsumme)[^\n]*?(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})/i;
/** Name neben „Verkauft von“; in der Adresszeile steht er erst darunter */
const VERKAEUFER = /Verkauft von:?[ \t]+(\S(?:[^\n]*?\S)?)(?=[ \t]{2,}|[ \t]*(?:\n|$))/i;
const ERSTE_SEITE = /Seite\s+1\s*(?:von|\/)\s*\d/i;

/**
 * Amazon setzt manchen Rechnungen eine Bestellübersicht („Quittung“) voran, die den Artikel eines anderen Verkäufers wiederholt.
 * Dafür gibt es eine eigene Rechnung – mitgelesen würde er doppelt zählen.
 * Ergebnis: Index der ersten Rechnungsseite, 0 = alles lesen. Im Zweifel immer 0, damit keine Rechnungsseite fehlt.
 */
export function ersteRechnungsseite(seiten: string[]): number {
  const ab = seiten.findIndex((s) => RECHNUNGSNUMMER.test(s));
  if (ab <= 0 || !GESAMTBETRAG.test(seiten[ab]) || !ERSTE_SEITE.test(seiten[ab])) return 0;
  const bestellung = BESTELLNUMMER.exec(seiten[ab])?.[0];
  const verkaeufer = VERKAEUFER.exec(seiten[ab])?.[1].toLowerCase();
  if (!bestellung || !verkaeufer) return 0;
  const nurUebersicht = seiten.slice(0, ab).every((s) => {
    const anderer = VERKAEUFER.exec(s)?.[1].toLowerCase();
    return anderer && anderer !== verkaeufer && BESTELLNUMMER.exec(s)?.[0] === bestellung && !BELEGWORT.test(s) && GESAMTBETRAG.test(s);
  });
  return nurUebersicht && ERSTE_SEITE.test(seiten[0]) ? ab : 0;
}

/** PDF ohne vorangestellte Bestellübersicht, nur für die Texterkennung; null = unverändert lesen */
export async function ohneBestelluebersicht(pdf: Buffer): Promise<{ pdf: Buffer; weggelassen: number } | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tillsplit-seiten-"));
  try {
    const ein = path.join(dir, "bon.pdf");
    await fs.writeFile(ein, pdf);
    const { stdout } = await ausfuehren("pdftotext", ["-layout", ein, "-"], { maxBuffer: 10 * 1024 * 1024 });
    // pdftotext beendet jede Seite mit einem Seitenvorschub
    const seiten = stdout.split("\f").slice(0, -1);
    const ab = ersteRechnungsseite(seiten);
    if (!ab) return null;
    await ausfuehren("pdfseparate", ["-f", String(ab + 1), "-l", String(seiten.length), ein, path.join(dir, "seite-%d.pdf")]);
    const teile = seiten.slice(ab).map((_, i) => path.join(dir, `seite-${ab + 1 + i}.pdf`));
    const aus = path.join(dir, "rechnung.pdf");
    if (teile.length > 1) await ausfuehren("pdfunite", [...teile, aus]);
    return { pdf: await fs.readFile(teile.length > 1 ? aus : teile[0]), weggelassen: ab };
  } catch (e) {
    console.warn("Bestellübersicht nicht geprüft, PDF wird ganz gelesen:", (e as Error).message);
    return null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
