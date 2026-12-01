-- Jarvis — database for accounts, notes / to-do sync and the phone remote.
-- Run once in the Supabase SQL editor of the project. Safe to run again.
--
-- What the desktop app and the phone page use:
--   auth          Supabase Auth (email + password). Every row and every channel belongs to auth.uid().
--   public.notes  the Notes panel
--   public.tasks  the To-do list (+ complete_task / uncomplete_task)
--   realtime      one private channel per user, "remote-<user id>": the PC and the phone find each
--                 other on it (presence) and exchange the call set-up messages (broadcast).

-- ── notes ────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.notes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title       text not null default '',
  body        text not null default '',
  pinned      boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists notes_user_updated on public.notes (user_id, pinned desc, updated_at desc);

-- ── tasks ────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.tasks (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title             text not null default '',
  notes             text,
  status            text not null default 'open',
  due_at            timestamptz,
  all_day           boolean not null default false,
  recurrence        text,
  recurrence_until  timestamptz,
  position          double precision not null default (-extract(epoch from now())),
  focus             boolean not null default false,
  source            text not null default 'app',
  completed_at      timestamptz,
  archived_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists tasks_user_status on public.tasks (user_id, status, due_at);

-- updated_at follows every change
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists notes_touch on public.notes;
create trigger notes_touch before update on public.notes for each row execute function public.touch_updated_at();
drop trigger if exists tasks_touch on public.tasks;
create trigger tasks_touch before update on public.tasks for each row execute function public.touch_updated_at();

-- ── each user sees and changes only their own rows ──────────────────────────────────────────────
alter table public.notes enable row level security;
alter table public.tasks enable row level security;

drop policy if exists "notes: own rows" on public.notes;
create policy "notes: own rows" on public.notes for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "tasks: own rows" on public.tasks;
create policy "tasks: own rows" on public.tasks for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ── finishing a to-do ───────────────────────────────────────────────────────────────────────────
-- A repeating to-do moves to its next date and stays open; any other one is marked done.
create or replace function public.complete_task(p_task_id uuid, p_next_due timestamptz default null)
returns public.tasks language plpgsql security invoker set search_path = public as $$
declare
  result public.tasks;
begin
  if p_next_due is not null then
    update public.tasks set due_at = p_next_due, status = 'open', completed_at = null
      where id = p_task_id and user_id = auth.uid() returning * into result;
  else
    update public.tasks set status = 'done', completed_at = now()
      where id = p_task_id and user_id = auth.uid() returning * into result;
  end if;
  return result;
end $$;

create or replace function public.uncomplete_task(p_task_id uuid)
returns public.tasks language plpgsql security invoker set search_path = public as $$
declare
  result public.tasks;
begin
  update public.tasks set status = 'open', completed_at = null
    where id = p_task_id and user_id = auth.uid() returning * into result;
  return result;
end $$;

grant execute on function public.complete_task(uuid, timestamptz) to authenticated;
grant execute on function public.uncomplete_task(uuid) to authenticated;

-- ── feedback: what users send from the app (ratings, messages, interview answers) ─────────────────
-- Anyone using the app can add a row, signed in or not; rows can be read only from the dashboard.
create table if not exists public.feedback (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid default auth.uid() references auth.users (id) on delete set null,
  rating       smallint check (rating between 1 and 5),
  category     text not null default 'general',
  message      text not null default '',
  email        text,
  name         text,
  source       text,
  app_version  text,
  platform     text,
  created_at   timestamptz not null default now()
);
alter table public.feedback enable row level security;
drop policy if exists "feedback: anyone can send" on public.feedback;
create policy "feedback: anyone can send" on public.feedback for insert to anon, authenticated
  with check (user_id is null or user_id = auth.uid());
grant insert on public.feedback to anon, authenticated;

-- ── usage records: app opened, onboarding steps, "how did you find us", characters, contact form ─────
create table if not exists public.events (
  id           bigint generated always as identity primary key,
  user_id      uuid default auth.uid() references auth.users (id) on delete set null,
  device_id    text,
  kind         text not null,
  data         jsonb,
  app_version  text,
  platform     text,
  created_at   timestamptz not null default now()
);
create index if not exists events_kind_time on public.events (kind, created_at desc);
alter table public.events enable row level security;
drop policy if exists "events: anyone can add" on public.events;
create policy "events: anyone can add" on public.events for insert to anon, authenticated
  with check (user_id is null or user_id = auth.uid());
grant insert on public.events to anon, authenticated;

-- ── settings the owner changes from the dashboard, read by every app ────────────────────────────────
--   support      {"email": "...", "whatsapp": {"number": "8801...", "display": "+880 1..."}}
--   channel_url  "https://..."
create table if not exists public.app_config (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now()
);
alter table public.app_config enable row level security;
drop policy if exists "app_config: anyone can read" on public.app_config;
create policy "app_config: anyone can read" on public.app_config for select to anon, authenticated using (true);
grant select on public.app_config to anon, authenticated;

-- ── phone remote: one private realtime channel per user ─────────────────────────────────────────
-- The PC and the phone sign in to the same account and meet on "remote-<user id>". Nobody else
-- can listen to or send on that channel.
drop policy if exists "remote: listen on own channel" on realtime.messages;
create policy "remote: listen on own channel" on realtime.messages for select to authenticated
  using (realtime.topic() = 'remote-' || auth.uid()::text and extension in ('broadcast', 'presence'));

drop policy if exists "remote: send on own channel" on realtime.messages;
create policy "remote: send on own channel" on realtime.messages for insert to authenticated
  with check (realtime.topic() = 'remote-' || auth.uid()::text and extension in ('broadcast', 'presence'));
