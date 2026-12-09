-- Jarvis — voice notes sent with feedback.
-- Run once in the Supabase SQL editor, after schema.sql. Safe to run again (it also updates an
-- earlier run of this file). How to apply: supabase/README.md.
--
-- How it works:
--   1. A signed-in user records a short voice note in the Feedback window and presses Send.
--   2. The app (electron/services/api-bridge.js) uploads the sound, with the user's own sign-in, to
--      the private storage bucket "feedback-voice" as  <user id>/<48 random hex>.<webm|ogg|m4a>
--      and then adds the feedback row with that name in voice_path and its length in voice_seconds.
--   3. The owner listens from the dashboard: Storage → feedback-voice → the file named in the row.
--
-- Who can do what:
--   - only a signed-in user can add a voice note, and only inside the folder named after their own
--     user id; a feedback row may point only at a file in that same folder;
--   - nobody can list, open, change or delete voice notes through the API (there is no select,
--     update or delete policy): only the dashboard / service role sees them;
--   - at most 2 MB per file, and only audio/webm, audio/ogg or audio/mp4; at most 120 seconds.
--
-- The app keeps voice notes only after the last step of this file (app_config "feedback_voice")
-- is set to true. Until then the recorder stays hidden and no sound leaves the user's PC.
-- Names used by the app, which must match this file: bucket "feedback-voice"; columns
-- public.feedback.voice_path and public.feedback.voice_seconds.

-- ── the feedback row: where its voice note is ───────────────────────────────────────────────────────
alter table public.feedback add column if not exists voice_path text;
alter table public.feedback add column if not exists voice_seconds numeric(5, 1);

alter table public.feedback drop constraint if exists feedback_voice_path_shape;
alter table public.feedback add constraint feedback_voice_path_shape check (
  voice_path is null
  or voice_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{48}\.(webm|ogg|m4a)$'
);
alter table public.feedback drop constraint if exists feedback_voice_seconds_range;
alter table public.feedback add constraint feedback_voice_seconds_range check (
  voice_seconds is null or (voice_seconds > 0 and voice_seconds <= 120)
);

-- A row that carries a voice note must come from the signed-in user it names, and point into that
-- user's own folder. (Restrictive: it narrows "feedback: anyone can send" from schema.sql; rows
-- without a voice note are not affected.)
drop policy if exists "feedback: voice notes are the sender's own" on public.feedback;
create policy "feedback: voice notes are the sender's own" on public.feedback
  as restrictive for insert to anon, authenticated
  with check (
    voice_path is null
    or (
      auth.uid() is not null
      and user_id = auth.uid()
      and split_part(voice_path, '/', 1) = auth.uid()::text
    )
  );

-- Make the API see the new columns at once.
notify pgrst, 'reload schema';

-- ── the sound files: a private bucket, at most 2 MB each, three audio types ─────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('feedback-voice', 'feedback-voice', false, 2097152, array['audio/webm', 'audio/ogg', 'audio/mp4'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- The earlier version of this file let anyone (signed out too) add a file: removed.
drop policy if exists "feedback voice: anyone can send" on storage.objects;

-- A signed-in user may add a file only in their own folder, under the name shape the app uses.
-- There is deliberately no policy to read, list, change or delete: files open only from the dashboard.
drop policy if exists "feedback voice: signed-in users add their own" on storage.objects;
create policy "feedback voice: signed-in users add their own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'feedback-voice'
    and (storage.foldername(name))[1] = auth.uid()::text
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{48}\.(webm|ogg|m4a)$'
  );

-- ── switch it on (run this line last; the apps see it at their next start) ──────────────────────────
-- insert into public.app_config (key, value) values ('feedback_voice', 'true')
--   on conflict (key) do update set value = excluded.value, updated_at = now();
--
-- Switch it off again:
-- delete from public.app_config where key = 'feedback_voice';
