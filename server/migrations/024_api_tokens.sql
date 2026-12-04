-- API-Tokens für Fremd-Apps (z. B. Fahrtenbuch): nur lesend, nur für /api/v1/…, je Benutzer und Haushalt.
-- Gespeichert wird nur der SHA-256-Hash; der Token selbst wird beim Anlegen einmal angezeigt.
create table if not exists api_tokens (
  id            serial primary key,
  benutzer_id   int not null references benutzer(id) on delete cascade,
  haushalt_id   int not null references haushalte(id) on delete cascade,
  name          text not null,
  token_hash    text not null unique,
  -- Anfang des Tokens zum Wiedererkennen („ts_AbCd…“)
  anfang        text not null,
  -- zusätzlich Finanzdaten aus Actual lesen (nur wenn der Benutzer finanzen_sehen hat)
  finanzen      boolean not null default false,
  erstellt_am   timestamptz not null default now(),
  zuletzt_am    timestamptz,
  zuletzt_ip    text,
  widerrufen_am timestamptz
);
create index if not exists api_tokens_benutzer_idx on api_tokens (benutzer_id);
