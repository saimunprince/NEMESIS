-- Jarvis — voice notes sent with feedback.
-- Run once in the SQL editor, after schema.sql. Safe to run again.
--
-- How it works:
--   1. A user records a short voice note in the Feedback window and presses Send.
--   2. The app puts the sound in the private storage bucket "feedback-voice" under a random name,
--      and the feedback row carries that name in voice_path (and its length in voice_seconds).
--   3. The owner listens from the dashboard: Storage → feedback-voice → the file named in the row.
--
-- The app keeps voice notes only after the last step of this file (app_config "feedback_voice")
-- is set to true. Until then the recorder stays hidden and no sound leaves the user's PC.

-- ── the feedback row: where its voice note is ───────────────────────────────────────────────────────
alter table public.feedback add column if not exists voice_path text;
alter table public.feedback add column if not exists voice_seconds numeric(5, 1);
-- Make the API see the new columns at once.
notify pgrst, 'reload schema';

-- ── the sound files: a private bucket, at most 2 MB each ────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('feedback-voice', 'feedback-voice', false, 2097152, array['audio/webm', 'audio/ogg', 'audio/mp4'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Anyone using the app can add a file, signed in or not (as with the feedback table). There is no
-- policy to read, list, change or delete: files can be opened only from the dashboard.
drop policy if exists "feedback voice: anyone can send" on storage.objects;
create policy "feedback voice: anyone can send" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'feedback-voice');

-- ── switch it on (run this line last; the apps see it at their next start) ──────────────────────────
-- insert into public.app_config (key, value) values ('feedback_voice', 'true')
--   on conflict (key) do update set value = excluded.value, updated_at = now();
--
-- Switch it off again:
-- delete from public.app_config where key = 'feedback_voice';
