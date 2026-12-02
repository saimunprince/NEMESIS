-- Jarvis — manual payment (bKash / Nagad / Rocket / Upay) and the lifetime licence.
-- Run once in the SQL editor, after schema.sql. Safe to run again.
--
-- How it works:
--   1. The owner puts the price and the payment numbers in app_config, key "payment" (example at
--      the end of this file).
--   2. A user pays, then sends the payment screenshot from the app. A row appears in
--      payment_claims (status "pending") and the picture in the storage bucket "payment-proofs".
--   3. The owner opens the claim in the Table Editor, checks the screenshot, and sets status to
--      "approved" (or "rejected", with a message the user will see).
--   4. Approving gives the user a licence (table licences). The app sees it within a minute.

-- ── claims: one per screenshot sent ─────────────────────────────────────────────────────────────────
create table if not exists public.payment_claims (
  ref           text primary key default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  email         text,
  method        text not null,
  order_kind    text not null default 'lifetime',
  image_path    text,
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  message       text,
  submitted_at  timestamptz not null default now(),
  reviewed_at   timestamptz
);
create index if not exists payment_claims_user on public.payment_claims (user_id, submitted_at desc);
alter table public.payment_claims enable row level security;

drop policy if exists "claims: see own" on public.payment_claims;
create policy "claims: see own" on public.payment_claims for select to authenticated using (user_id = auth.uid());
drop policy if exists "claims: send own" on public.payment_claims;
create policy "claims: send own" on public.payment_claims for insert to authenticated
  with check (user_id = auth.uid() and status = 'pending' and reviewed_at is null and message is null);
-- "Sent the wrong screenshot? Replace it": a user may take back a claim nobody has looked at yet.
drop policy if exists "claims: take back own pending" on public.payment_claims;
create policy "claims: take back own pending" on public.payment_claims for delete to authenticated
  using (user_id = auth.uid() and status = 'pending');

-- ── licences: what a user has bought ────────────────────────────────────────────────────────────────
create table if not exists public.licences (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  kind        text not null default 'lifetime',
  devices     int not null default 3,
  source_ref  text,
  granted_at  timestamptz not null default now()
);
alter table public.licences enable row level security;
drop policy if exists "licences: see own" on public.licences;
create policy "licences: see own" on public.licences for select to authenticated using (user_id = auth.uid());

-- Approving a claim (in the dashboard) grants the licence and stamps the review time.
create or replace function public.on_claim_reviewed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status and new.status in ('approved', 'rejected') then
    new.reviewed_at := coalesce(new.reviewed_at, now());
  end if;
  if new.status = 'approved' and old.status is distinct from 'approved' then
    insert into public.licences (user_id, kind, source_ref) values (new.user_id, new.order_kind, new.ref)
      on conflict (user_id) do nothing;
  end if;
  return new;
end $$;
drop trigger if exists claim_reviewed on public.payment_claims;
create trigger claim_reviewed before update on public.payment_claims for each row execute function public.on_claim_reviewed();

-- ── screenshots: a private bucket, one folder per user ──────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payment-proofs', 'payment-proofs', false, 4194304, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "proofs: upload own" on storage.objects;
create policy "proofs: upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'payment-proofs' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "proofs: see own" on storage.objects;
create policy "proofs: see own" on storage.objects for select to authenticated
  using (bucket_id = 'payment-proofs' and (storage.foldername(name))[1] = auth.uid()::text);

-- ── example: the payment settings (edit the numbers and price, then run) ─────────────────────────────
-- insert into public.app_config (key, value) values ('payment', '{
--   "price": "৳ 2,500",
--   "notice": "Send the money, then upload the screenshot. We check it within a few hours.",
--   "methods": [
--     {"id": "bkash", "label": "bKash", "number": "01XXXXXXXXX", "type": "Send Money (Personal)"},
--     {"id": "nagad", "label": "Nagad", "number": "01XXXXXXXXX", "type": "Send Money (Personal)"}
--   ]
-- }') on conflict (key) do update set value = excluded.value, updated_at = now();
--
-- Lock the app until a licence is bought (leave out to keep Jarvis free for everyone):
-- insert into public.app_config (key, value) values ('licence_required', 'true')
--   on conflict (key) do update set value = excluded.value, updated_at = now();

-- ── device slots: a licence runs on up to `licences.devices` PCs ────────────────────────────────────
-- Each PC registers itself when it checks the licence; signing out of a PC frees its slot.
create table if not exists public.licence_devices (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  device_id   text not null,
  name        text,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  primary key (user_id, device_id)
);
alter table public.licence_devices enable row level security;
drop policy if exists "devices: own" on public.licence_devices;
create policy "devices: own" on public.licence_devices for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
