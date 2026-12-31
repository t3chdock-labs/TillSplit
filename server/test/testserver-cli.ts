/** Testserver für die Browser-Tests der Erweiterung: gibt eine JSON-Zeile aus und läuft, bis stdin schließt */
import { testserverStarten } from "./testserver.ts";

const s = await testserverStarten(process.argv[2]);
console.log(JSON.stringify({ basis: s.basis, cookie: s.cookie, importToken: await s.token("import"), leseToken: await s.token("lesen") }));
process.stdin.resume().once("end", () => void s.stoppen().then(() => process.exit(0)));
