-- NexusAI cloud tables. Run this in the Supabase SQL editor.
-- Local account ids stay in local_id. user_id is the Supabase auth user.

create extension if not exists pgcrypto;

create table if not exists public.characters (
  id uuid primary key default gen_random_uuid(),
  local_id text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null default 'Unnamed',
  title text not null default '',
  summary text not null default '',
  personality text not null default '',
  scenario text not null default '',
  greeting text not null default '',
  tags text not null default '',
  avatar text,
  banner text,
  visual_description text,
  visual_anchor text,
  visual_analyzed_for text not null default '',
  nsfw boolean not null default false,
  visibility text not null default 'PRIVATE',
  updated_at timestamptz not null default now()
);

create table if not exists public.scenarios (
  id uuid primary key default gen_random_uuid(),
  local_id text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  character_local_id text,
  title text not null default '',
  body text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.chats (
  id uuid primary key default gen_random_uuid(),
  local_id text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  character_local_id text,
  title text not null default 'New Chat',
  model text not null default 'llama-3-erato-v1',
  provider text not null default 'NOVELAI',
  conversation_summary text not null default '',
  conversation_summary_up_to integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  local_id text not null unique,
  chat_local_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null,
  content text not null default '',
  index integer not null default 0,
  deleted boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists characters_user_idx on public.characters (user_id);
create index if not exists scenarios_user_idx on public.scenarios (user_id);
create index if not exists chats_user_idx on public.chats (user_id);
create table if not exists public.personas (
  id uuid primary key default gen_random_uuid(),
  local_id text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null default '',
  avatar text,
  pronouns text not null default 'They/Them',
  physical text not null default '',
  attire text not null default '',
  visual_traits text not null default '',
  appearance text not null default '{}',
  avatar_snapshot text not null default '',
  avatar_snapshot_for text not null default '',
  visual_description text,
  visual_anchor text,
  visual_analyzed_for text not null default '',
  personality text not null default '',
  backstory text not null default '',
  speech text not null default '',
  is_default boolean not null default false,
  bound_character_ids text not null default '[]',
  updated_at timestamptz not null default now()
);

create index if not exists chat_messages_chat_idx on public.chat_messages (chat_local_id, index);
create index if not exists personas_user_idx on public.personas (user_id);

grant select, insert, update, delete on public.characters to authenticated;
grant select, insert, update, delete on public.scenarios to authenticated;
grant select, insert, update, delete on public.chats to authenticated;
grant select, insert, update, delete on public.chat_messages to authenticated;
grant select, insert, update, delete on public.personas to authenticated;

alter table public.characters enable row level security;
alter table public.scenarios enable row level security;
alter table public.chats enable row level security;
alter table public.chat_messages enable row level security;
alter table public.personas enable row level security;

drop policy if exists "own characters" on public.characters;
create policy "own characters" on public.characters
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "public published characters" on public.characters;
create policy "public published characters" on public.characters
  for select to anon, authenticated
  using (visibility = 'PUBLIC');

alter table public.characters add column if not exists banner text;

drop policy if exists "own scenarios" on public.scenarios;
create policy "own scenarios" on public.scenarios
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "own chats" on public.chats;
create policy "own chats" on public.chats
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "own chat messages" on public.chat_messages;
create policy "own chat messages" on public.chat_messages
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "own personas" on public.personas;
create policy "own personas" on public.personas
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Live updates. The browser keeps a realtime socket open and applies each change locally.
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['characters', 'scenarios', 'chats', 'chat_messages', 'personas']
    loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

-- Terms acceptance. See supabase/migrations/profiles_tos.sql.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  accepted_tos boolean not null default false,
  tos_accepted_at timestamptz
);

alter table public.profiles
  add column if not exists accepted_tos boolean not null default false;

alter table public.profiles
  add column if not exists tos_accepted_at timestamptz;

alter table public.profiles
  add column if not exists terms_accepted boolean not null default false;

alter table public.profiles
  add column if not exists terms_accepted_at timestamptz;

alter table public.profiles enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles
  for select to authenticated
  using (id = auth.uid());

drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists "insert own profile" on public.profiles;
create policy "insert own profile" on public.profiles
  for insert to authenticated
  with check (id = auth.uid());

drop policy if exists "Users can update own terms status" on public.profiles;
create policy "Users can update own terms status" on public.profiles
  for update
  using (auth.uid() = id);

grant select, insert, update on public.profiles to authenticated;

-- Persistent world engine. See supabase/migrations/20261016180000_world_engine.sql.
create extension if not exists vector with schema extensions;

create table if not exists public.world_states (
  session_id text primary key,
  stats jsonb not null default '{"trust":0,"inventory":[],"house":"","alignment":""}'::jsonb,
  unlocked_achievements text[] not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists public.memories (
  id uuid primary key default gen_random_uuid(),
  session_id text not null,
  content text not null,
  embedding extensions.vector(1536),
  created_at timestamptz not null default now()
);

create index if not exists memories_session_idx on public.memories (session_id);

create index if not exists memories_embedding_hnsw
  on public.memories
  using hnsw (embedding extensions.vector_cosine_ops);

revoke all on table public.world_states from anon, authenticated;
revoke all on table public.memories from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Credit enforcement + SubscribeStar billing (nexus schema).
-- The Prisma-managed tables live in the `nexus` schema (see commit 3fcc377).
-- These are idempotent, additive-only statements that mirror the runtime healers
-- in lib/ensure-credit-rpc.ts and lib/subscribestar.ts, so a fresh project and a
-- recovered project converge on the same shape. No drops, no data deletes.
-- ---------------------------------------------------------------------------
create schema if not exists nexus;

-- Daily text + image credit counters and the legacy/current billing columns.
alter table nexus."User" add column if not exists "creditsUsed" integer not null default 0;
alter table nexus."User" add column if not exists "creditsDay" text not null default '';
alter table nexus."User" add column if not exists "imageCreditsUsed" integer not null default 0;
alter table nexus."User" add column if not exists "imageCreditsDay" text not null default '';
alter table nexus."User" add column if not exists "subscribeStarId" text;
alter table nexus."User" add column if not exists "subscribeStarUsername" text;
alter table nexus."User" add column if not exists "subscribeStarPaidUntil" timestamp(3);
alter table nexus."User" add column if not exists "subscribeStarTierId" text;
-- Legacy PayPal id is retained but always cleared on SubscribeStar activation.
alter table nexus."User" add column if not exists "paypalSubscriptionId" text;
create unique index if not exists "User_subscribeStarId_key" on nexus."User" ("subscribeStarId");

-- SubscribeStar mirror columns on the public profile row.
alter table public.profiles add column if not exists subscribestar_id text;
alter table public.profiles add column if not exists subscribestar_paid_until timestamptz;
alter table public.profiles add column if not exists subscribestar_username text;
alter table public.profiles add column if not exists subscribestar_tier_id text;
create index if not exists profiles_subscribestar_id_idx on public.profiles (subscribestar_id);

-- Atomic daily credit consume/refund. Matches lib/ensure-credit-rpc.ts exactly.
create or replace function nexus.consume_daily_credit(p_user_id text, p_day text, p_limit integer)
returns boolean language plpgsql as $$
declare
  rows_updated integer;
begin
  update nexus."User"
    set "creditsDay" = p_day, "creditsUsed" = 1
    where id = p_user_id and ("creditsDay" is distinct from p_day);
  get diagnostics rows_updated = row_count;
  if rows_updated > 0 then return true; end if;

  if p_limit is null or p_limit < 0 then
    update nexus."User" set "creditsUsed" = "creditsUsed" + 1
      where id = p_user_id and "creditsDay" = p_day;
    get diagnostics rows_updated = row_count;
    return rows_updated > 0;
  end if;

  update nexus."User" set "creditsUsed" = "creditsUsed" + 1
    where id = p_user_id and "creditsDay" = p_day and "creditsUsed" < p_limit;
  get diagnostics rows_updated = row_count;
  return rows_updated > 0;
end;
$$;

create or replace function nexus.refund_daily_credit(p_user_id text, p_day text)
returns void language plpgsql as $$
begin
  update nexus."User" set "creditsUsed" = "creditsUsed" - 1
    where id = p_user_id and "creditsDay" = p_day and "creditsUsed" > 0;
end;
$$;

create or replace function nexus.consume_image_credit(p_user_id text, p_day text, p_limit integer)
returns boolean language plpgsql as $$
declare
  rows_updated integer;
begin
  if p_limit is null or p_limit <= 0 then return false; end if;

  update nexus."User"
    set "imageCreditsDay" = p_day, "imageCreditsUsed" = 1
    where id = p_user_id and ("imageCreditsDay" is distinct from p_day);
  get diagnostics rows_updated = row_count;
  if rows_updated > 0 then return true; end if;

  update nexus."User" set "imageCreditsUsed" = "imageCreditsUsed" + 1
    where id = p_user_id and "imageCreditsDay" = p_day and "imageCreditsUsed" < p_limit;
  get diagnostics rows_updated = row_count;
  return rows_updated > 0;
end;
$$;

create or replace function nexus.refund_image_credit(p_user_id text, p_day text)
returns void language plpgsql as $$
begin
  update nexus."User" set "imageCreditsUsed" = "imageCreditsUsed" - 1
    where id = p_user_id and "imageCreditsDay" = p_day and "imageCreditsUsed" > 0;
end;
$$;

