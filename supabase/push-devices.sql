-- Jarvis — phone list for "Hear from Jarvis" (Settings → phones that get notifications).
-- Additive only: run once in the SQL editor, after push.sql. Safe to run again.
-- The PC and the phone page both work without it (they fall back to the older columns);
-- with it, the list shows which browser each phone uses and when it was last opened.
--
--   label       a short name the phone page saves ("Android", "iPhone"). In push.sql already;
--               repeated here for tables made by an older push.sql.
--   created_at  when notifications were turned on (same: in push.sql already).
--   user_agent  the phone browser's user agent, for a friendly name ("Android phone · Chrome").
--   last_seen   the last time the phone page was opened with notifications on.
--
-- Row-level security is unchanged: "push subs: own" (push.sql) already limits every read,
-- update and delete to the account's own rows.

alter table public.push_subscriptions add column if not exists label      text;
alter table public.push_subscriptions add column if not exists created_at timestamptz not null default now();
alter table public.push_subscriptions add column if not exists user_agent text;
alter table public.push_subscriptions add column if not exists last_seen  timestamptz;

-- Keep what a phone can write short.
alter table public.push_subscriptions drop constraint if exists push_subscriptions_user_agent_len;
alter table public.push_subscriptions add constraint push_subscriptions_user_agent_len check (user_agent is null or char_length(user_agent) <= 400);
