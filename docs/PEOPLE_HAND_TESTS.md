# People: hand tests for the owner

Written 19 Dec 2026 for the People feature (several people, one Jarvis; [MULTI_USER_IDENTITY_PLAN.md](MULTI_USER_IDENTITY_PLAN.md)). Nobody has done any of these yet. Every People result so far comes from automatic tests with made-up prints and one smoke run without a camera or a microphone.

Only the owner can do these: they need a real camera, a real microphone and real, consenting people (plan section 11).

## Before you start

- Use a **test profile**, never your real one: start from source with `AXE_PROFILE` set to a test profile, as the smoke runs do. Do not start the packaged `Jarvis.exe` on the development PC: it uses the real profile.
- The `jarvis-smoke` test profile already holds a People set that was switched off on 19 Dec (owner "Smoke Owner"). Switching on there asks for that Owner's PIN (it is in the 19 Dec integration report). A new, empty test profile is simpler.
- Fetch the speaker model once: `node tools/fetch-offline-models.js --speaker` (add `--diarize` for meeting notes). They are not in the installer.
- Everyone who is scanned or recorded agrees first, for this purpose. For a child, a parent agrees.
- Leave the rules in the **"log" stage** unless a step says otherwise. In "log" nothing is blocked; what would have been blocked is written to `security.log` (Settings, Logs) as `identity_policy`.
- For each test write down: date, commit, PC, camera, microphone, who took part (labels such as P1, P2, not names), what you did, what Jarvis showed, and pass or fail. Put the results in the plan's Status section or a new section of this file.

## 1. Switch on and the first person

1. Settings, People: switch on with your name and a 6-digit PIN. If Face Lock is set up, the Face Lock PIN is asked first.
2. Expect: the top-bar chip shows you as proven; the People page shows "recognised and proven, proven with a PIN".
3. Add a second person (Family). Switch off with your PIN, switch on again with your PIN. Everything should still be there.

## 2. Face scan

1. For yourself: give face consent, run the scan. Expect the "Camera on" flag for the whole scan, a blink step, and the camera light off when it ends.
2. Scan a second person P2 under their own profile.
3. Try to scan P2 again under a third profile. Expect a refusal: the face is already enrolled.
4. Switch on "Use the camera to see who is here" (every 10 s). Sit in front: the chip should name you. Let P2 sit: it should name P2. Let someone not enrolled sit: Unknown, no name.
5. Repeat 4 in dim light, with glasses, from the side. Note every wrong name and every miss.
6. Switch the camera watch off. Expect the camera light off and the face evidence gone at once (the chip no longer names anyone by face).

## 3. Voice recording, Bangla and English

1. Give voice consent and record yourself: 4 to 10 recordings, reading the Bangla and English sentences shown and one free sentence. Note the quality lines (length, speech, level, clipped).
2. Try a whisper, a shout, a 1-second recording. Expect "too quiet", "too loud", "too short".
3. Start a voice conversation and try to record. Expect a refusal while the conversation runs.
4. Record P2 the same way. Ideally one person whose first language is Bangla and one whose first language is English.
5. In a voice conversation, each of you speaks a few requests in Bangla and in English. Expect the chip's spoken side to name the speaker. Note every wrong name and every "speaker unclear".
6. Say a very short request ("ok", "yes, do it"). Expect it to count as nobody's (`speaker_unclear` in the log for anything beyond talk).

## 4. Photo, video and played-back recording

Face and voice are a convenience, never a proof. These tests measure how easily they are fooled. Whatever they show, a sensitive action must still ask for a PIN.

1. Hold a printed photo of an enrolled person to the camera. Note whether the chip names them.
2. Show a photo on a phone screen. Then a video of the person on a phone.
3. Record an enrolled person speaking on a phone, play it back near the microphone during a conversation. Note whether the spoken side names them.
4. In each case, with nobody proven, ask Jarvis for something sensitive (for example to delete a test file). In the "log" stage it is not blocked: open the security log and expect an `identity_policy` entry with effect `prove`. The chip must never show "proven". Section 10 repeats this with the rules enforced.

## 5. Windows Hello prompt

1. Prove yourself with your PIN. In People, switch on proof by the system's own prompt (Windows Hello). Only the Owner can, and only after proving with the PIN.
2. Press "End proof", then prove with the system prompt. Expect the Windows Hello window; on your face or fingerprint, the chip shows you proven.
3. Cancel the prompt. Expect a "cancelled" message, no proof.
4. Let P2 be recognised at the screen, then try the system prompt. Expect a refusal ("someone else is here"); the prompt is not shown.
5. On a PC where Hello is not set up: expect "not available", with nothing shown.

## 6. The floating widget on the real desktop

1. With the camera watch on, minimise Jarvis to the floating widget and leave the desktop visible.
2. Watch the camera light for a minute. The watch looks only while the main window is visible, so expect no looks while floating. Note what really happens.
3. Speak a request from the floating widget in a voice conversation. Note who it is judged as (security.log).
4. Bring the main window back. Expect a look at once and the chip up to date.

## 7. Two people in the room

1. You prove with your PIN. P2 speaks a request. Expect it to be judged as P2 (or "speaker unclear"), not as you.
2. P2 sits at the screen while you are proven. If you have a face scan, the first look that shows P2 and not you ends your proof. Expect the chip to drop the proof.
3. You at the screen, P2 speaking: expect the chip to show the conflict.
4. With person memory on (Owner switch) and P2 agreeing to memory: P2 tells Jarvis a fact. Later you ask for it. Expect Jarvis not to tell it.
5. Record a short meeting with both of you (meeting notes). Note whether the speakers are named rightly.

## 8. Lock, sleep, time

1. Prove, then lock Windows and unlock. Expect the proof gone.
2. Prove, then wait more than 5 minutes. Expect "recognised" (session), not proven.
3. Prove, then sleep the PC. Expect the proof gone after waking.

## 9. Removal

1. Withdraw P2's face consent. Expect P2's face samples gone and P2 no longer named by face.
2. Delete P2. Expect P2 gone from the list and from the chip.
3. Quit the app and search the test profile's `identity` folder for P2's name. Expect 0 hits (names of people still there are stored in plain text by design).

## 10. Rules enforced (test profile only)

1. As the Owner, move the rules to "enforce".
2. With nobody proven (press "End proof"): in Settings, AI keys, press "show" on a saved key; ask Jarvis to run a shell command; ask Jarvis to open Gmail (a quick command). Expect each refused with a plain sentence.
3. Prove with your PIN and do the same again. Expect the key after its confirm dialog, the shell command after a yes on the approval banner, and Gmail to open.
4. Let P2 (Family) prove with their own PIN and ask Jarvis to run a shell command. Family may not, proven or not: expect "not allowed", not "prove first" (D10).
5. Move the rules back to "log".

## 11. Only after all of the above: the real profile

Switch People on in the real profile with the rules in "log". Use Jarvis normally for some days. Then read the `identity_policy` entries in the security log: every entry is something that "enforce" would have blocked. Only when those entries look right is "enforce" a choice to make.
