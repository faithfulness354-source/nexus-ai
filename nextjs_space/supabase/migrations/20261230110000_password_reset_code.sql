-- Six-digit password reset codes. The app also creates this table on first use (lib/password-reset.ts).
-- Server-only: row level security is on with no policies.
create table if not exists nexus."PasswordResetCode" (
  "email" text primary key,
  "codeHash" text not null,
  "expiresAt" timestamp(3) not null,
  "attempts" integer not null default 0,
  "usedAt" timestamp(3),
  "sentAt" timestamp(3) not null,
  "sendCount" integer not null default 1,
  "windowStart" timestamp(3) not null
);

alter table nexus."PasswordResetCode" enable row level security;
