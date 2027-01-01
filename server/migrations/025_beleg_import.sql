-- Beleg-Import durch Fremd-Apps (z. B. Browser-Erweiterung für Amazon-Rechnungen)

-- Art des API-Zugangs: „lesen“ wie bisher (nur GET), „import“ darf ausschließlich Belege hochladen und nichts lesen
alter table api_tokens add column if not exists art text not null default 'lesen' check (art in ('lesen', 'import'));

-- Privat oder Gewerbe (Filter in der Bon-Liste)
alter table bons add column if not exists bereich text not null default 'privat' check (bereich in ('privat', 'gewerbe'));

-- Was wurde importiert? Dubletten: Bestellnummer + Prüfsumme der Datei. Der Eintrag bleibt stehen, wenn der Bon
-- gelöscht wird – ein gelöschter Beleg kommt beim nächsten Lauf also nicht wieder.
create table if not exists beleg_importe (
  id             serial primary key,
  haushalt_id    int not null references haushalte(id) on delete cascade,
  quelle         text not null,
  bestellnummer  text not null,
  datei_sha256   text not null,
  -- Kennung des Dokuments beim Händler (falls bekannt): erkennt denselben Beleg auch, wenn die PDF-Datei neu erzeugt wurde
  beleg_kennung  text,
  verkaeufer     text,
  bestelldatum   date,
  -- Gesamtbetrag der Bestellung (kann vom Betrag der einzelnen Rechnung abweichen)
  bestellung_cent int,
  bon_id         int references bons(id) on delete set null,
  erstellt_am    timestamptz not null default now(),
  unique (haushalt_id, quelle, bestellnummer, datei_sha256)
);
create unique index if not exists beleg_importe_kennung_idx on beleg_importe (haushalt_id, quelle, bestellnummer, beleg_kennung) where beleg_kennung is not null;
create index if not exists beleg_importe_bon_idx on beleg_importe (bon_id) where bon_id is not null;
