-- Jarvis — "Hear from Jarvis": the PC sends a notification to the user's phone (Web Push).
-- Run once in the SQL editor, after schema.sql. Safe to run again.
--
--   push_keys           one VAPID key pair per account. The PC makes it on first use; the phone page
--                       reads the public half to subscribe. Only the account itself can see it.
--   push_subscriptions  one row per phone (browser) that turned notifications on.

create table if not exists public.push_keys (
  user_id      uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  public_key   text not null,
  private_key  text not null,
  created_at   timestamptz not null default now()
);
alter table public.push_keys enable row level security;
drop policy if exists "push keys: own" on public.push_keys;
create policy "push keys: own" on public.push_keys for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create table if not exists public.push_subscriptions (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint    text not null,
  p256dh      text not null,
  auth        text not null,
  label       text,
  created_at  timestamptz not null default now(),
  primary key (user_id, endpoint)
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "push subs: own" on public.push_subscriptions;
create policy "push subs: own" on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
