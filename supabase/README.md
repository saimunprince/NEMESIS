# Supabase SQL

The SQL the owner runs in the project's Supabase dashboard. Each file is safe to run again.

| File | What | Run after |
|---|---|---|
| `schema.sql` | accounts, notes / to-do sync, phone remote, feedback, usage records, owner settings | — |
| `push.sql` | "Hear from Jarvis" (Web Push to the phone) | `schema.sql` |
| `push-devices.sql` | the phone list in Settings | `push.sql` |
| `billing.sql` | manual payment and the lifetime licence | `schema.sql` |
| `feedback-voice.sql` | voice notes sent with feedback | `schema.sql` |

## Feedback voice notes: how to apply

1. Open the project in the Supabase dashboard, then **SQL Editor → New query**.
2. Paste all of `supabase/feedback-voice.sql` and press **Run**. It should end with "Success. No rows returned". This makes:
   - the private storage bucket `feedback-voice` (2 MB per file; `audio/webm`, `audio/ogg`, `audio/mp4` only);
   - one storage policy: a signed-in user may add a file only in the folder named after their own user id. There is no policy to read, list, change or delete, so nobody can see anyone's notes through the app or the API;
   - the columns `voice_path` and `voice_seconds` on `public.feedback`, with checks on their shape (path `<user id>/<48 hex>.<webm|ogg|m4a>`, length 0–120 seconds), and a rule that a row with a voice note must come from that same signed-in user.
3. Check it: **Storage** lists `feedback-voice` marked private, and **Storage → Policies** shows "feedback voice: signed-in users add their own" under `objects`.
4. Switch voice notes on: run the `insert into public.app_config …` line at the end of the file (it is commented out; remove the `--` before it). Apps pick it up at their next start; until then the recorder stays hidden.
5. Listen to a note: open the feedback row, copy its `voice_path`, then **Storage → feedback-voice →** that folder and file.

Switch off again with the `delete from public.app_config …` line at the end of the file. The files stay in the bucket until you delete them from the dashboard.

If the app says the voice note was not kept because voice note storage is not set up, step 2 has not run on this project (the bucket is missing). The rating and words are still sent.
