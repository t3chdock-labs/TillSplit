# Amazon-Rechnungen importieren

Die Browser-Erweiterung im Ordner `extension/` sammelt auf Knopfdruck die Rechnungen eines Zeitraums von amazon.de
und lädt sie als PDF in TillSplit hoch. Chrome oder Edge ab Version 120.

> Die Selektoren in `extension/src/selectors.js` sind bisher nur mit nachgebauten Seiten getestet.
> Der erste Lauf mit einem echten Konto sollte ein Probelauf über einen Monat sein.

## Einrichten

1. **TillSplit** auf einen Stand mit Migration `025_beleg_import.sql` bringen. Vorher ein Backup anlegen
   (*Admin-Bereich → Backups*). Die Migration läuft beim Start von selbst.
2. **Zugang anlegen:** in TillSplit *Mein Konto → Apps verbinden*, Art „Nur Belege importieren“. Der Zugang wird nur einmal angezeigt.
3. **Erweiterung laden:** `chrome://extensions` (Edge: `edge://extensions`) öffnen, „Entwicklermodus“ einschalten,
   „Entpackte Erweiterung laden“ und den Ordner `extension/` wählen.
4. Auf das Symbol der Erweiterung klicken, Adresse und Zugang eintragen, „Speichern und testen“.
   Der Browser fragt nach dem Zugriff auf genau diese Adresse.

## Benutzen

1. Im selben Browser bei amazon.de angemeldet sein, Zeitraum wählen, „Rechnungen sammeln“.
2. Belege abwählen und als „Privat“ (Standard) oder „Gewerbe“ markieren. Ein Klick auf den Beleg zeigt das PDF.
   Die Liste zeigt den Betrag der einzelnen Rechnung, gelesen aus dem PDF im Browser. Weicht die Bestellsumme ab, steht
   sie klein darunter. Ist der Betrag nicht eindeutig, steht dort „nicht erkannt“. In TillSplit zählt, was TillSplit selbst liest.
3. „Probelauf“ ist eingeschaltet: Es wird nichts hochgeladen. Für den echten Import das Häkchen entfernen.
4. Der Bericht zeigt importierte, übersprungene, fehlerhafte Belege und Bestellungen ohne Rechnung, jeweils mit Link.

**Buchen in Actual:** Standardmäßig werden nur Bestellungen der letzten 60 Tage gebucht, ältere bekommen das Konto
„Ohne Actual“. So ändern sich alte Monate nicht. Am Bon lässt sich das später ändern.

## Regeln der Erweiterung

- Läuft nur nach einem Klick, in einem eigenen Amazon-Tab. In anderen Tabs wird nichts eingeschleust.
- Nur GET-Anfragen, nur an die Adressen aus `allowedPaths` (Bestellübersicht, Bestelldetails, Rechnungsmenü, PDF).
  Nacheinander, mit 3 bis 6 Sekunden Pause.
- Bei Anmeldung, Captcha oder Sperre hält sie an und wartet, bis der Benutzer das selbst erledigt hat.
- Cookies und Passwörter werden weder gelesen noch gespeichert noch übertragen. Gespeichert sind nur Adresse und
  Zugang von TillSplit (`chrome.storage.local`, unverschlüsselt im Browserprofil).
- Rechte: `storage`, `scripting`, Zugriff auf `www.amazon.de` und – erst nach Bestätigung – auf die eigene
  TillSplit-Adresse. Diese steht nicht im Manifest, weil das Repository öffentlich ist; deshalb `optional_host_permissions`.

## Dubletten

Verlinkt Amazon dieselbe Rechnung in einer Bestellung mehrfach, zeigt die Erweiterung sie nur einmal und nennt die Anzahl
der zusammengefassten Rechnungen. Verglichen werden die Dokument-Kennung und der PDF-Inhalt ohne Erstellungsdatum und Datei-ID.

TillSplit merkt sich jeden Import in `beleg_importe`: Quelle, Bestellnummer und SHA-256 der PDF-Datei.

| Fall | Ergebnis |
|---|---|
| gleiche Bestellnummer und Prüfsumme | übersprungen |
| gleiche Bestellnummer und Dokument-Kennung von Amazon, aber neu erzeugte PDF-Datei | übersprungen |
| Datei schon von Hand hochgeladen | übersprungen, der Bon bleibt unverändert |
| Bon in TillSplit gelöscht | übersprungen; bei Bedarf von Hand hochladen |
| früher von Hand hochgeladen, Amazon liefert aber eine andere Datei | wird importiert; stimmen Händler, Datum und Summe überein, markiert TillSplit ihn als „Doppelt?“ und bucht ihn nicht |

## Rechnungen mit vorangestellter Bestellübersicht

Hat eine Bestellung mehrere Verkäufer, stellt Amazon manchen Rechnungen eine Übersichtsseite voran, die den Artikel des
anderen Verkäufers wiederholt. TillSplit liest diese Seite nicht mit, sonst wäre der Artikel doppelt erfasst, und vermerkt
das in der Notiz des Bons. Das gilt nur, wenn die Seite dieselbe Bestellnummer, aber einen anderen Verkäufer, einen eigenen
Gesamtbetrag und eine eigene Seitenzählung hat und nirgends „Rechnung“ steht. Gibt es für den anderen Artikel keine
eigene Rechnung, muss er von Hand ergänzt werden. Die PDF-Datei bleibt unverändert.

## Schnittstelle

`POST /api/v1/belege`, `multipart/form-data`, Kopfzeile `Authorization: Bearer ts_…` (Art „import“), genau eine PDF-Datei bis 25 MB.

| Feld | Pflicht | Inhalt |
|---|---|---|
| `quelle` | ja | z. B. `amazon.de` |
| `bestellnummer` | ja | Buchstaben, Ziffern, Bindestrich |
| `bestelldatum` | | `JJJJ-MM-TT` |
| `verkaeufer` | | Text |
| `bestellung_cent` | | Gesamtbetrag der Bestellung in Cent |
| `bereich` | | `privat` (Standard) oder `gewerbe` |
| `beleg_kennung` | | Kennung des Dokuments beim Händler |
| `ohne_actual` | | `true`: nur in TillSplit erfassen |

Antwort: `201 {"ergebnis":"neu","id":…}` oder `200 {"ergebnis":"vorhanden","id":…,"geloescht":false}`.

## Wenn Amazon seine Seiten ändert

Die Erweiterung meldet dann einen Fehler statt „0 Rechnungen“. Anzupassen ist nur `extension/src/selectors.js`.
Danach die Beispielseiten in `extension/test/fixtures/pages.js` nachziehen – nur mit erfundenen Daten.

## PDF.js

`extension/vendor/pdfjs/` ist eine unveränderte Kopie aus `pdfjs-dist` (Apache-2.0, Ordner `legacy/build`). Nach einem
Versionswechsel in `extension/package.json` die zwei Dateien neu kopieren; ein Test prüft, ob sie übereinstimmen.

## Tests

Auf dem Entwicklungsrechner im Terminal (Node 24), im Hauptordner des Projekts:

```bash
(cd server && npm ci && npm test)
```

```bash
(cd extension && npm ci && npm test && npm run test:e2e)
```

`npm test` in `server` startet einen echten Server mit Wegwerf-Datenbank. `test:e2e` lädt die Erweiterung in ein
installiertes Chrome mit Wegwerf-Profil; alle Adressen außer den nachgebauten sind gesperrt.

## Bekannte Grenzen

- Archivierte Bestellungen und reine Digitalkäufe, die nicht in der Bestellübersicht stehen, werden nicht erfasst.
- Leitet Amazon ein PDF auf eine andere Adresse um, erscheint es als Fehler.
- Amazon schränkt automatisierte Zugriffe in seinen Nutzungsbedingungen ein.
