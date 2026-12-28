-- Rolling conversation summary for long-running roleplay sessions.
-- Source of truth for the token-optimization pipeline; mirrored to ChatSession.memorySummary.
alter table public.chats
  add column if not exists conversation_summary text not null default '';

-- Number of leading messages already folded into conversation_summary.
alter table public.chats
  add column if not exists conversation_summary_up_to integer not null default 0;
