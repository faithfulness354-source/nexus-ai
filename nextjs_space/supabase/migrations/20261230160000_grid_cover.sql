-- Pre-rendered 2:3 covers for browse-grid cards, keyed by a hash of the original image address.
-- The app also creates this table on first use (lib/grid-cover-store.ts).
-- Server-only: row level security is on with no policies.
create table if not exists nexus."GridCover" (
  "sourceKey" text primary key,
  "status" text not null,
  "url" text not null default '',
  "mode" text not null default '',
  "detail" text not null default '',
  "updatedAt" timestamp(3) not null default now()
);

alter table nexus."GridCover" enable row level security;
