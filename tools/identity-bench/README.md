# Identity bench

A measuring tool for People (who is speaking, who is present). It runs recordings of real,
consenting people through the app's own code and counts what the app would have answered, so that
the lines in `electron/services/identity/match.js` can be set from numbers instead of guesses
(the People feature; it is off by default, see `docs/KNOWN_LIMITATIONS.md`).

**Nothing here is an accuracy claim.** The lines in `match.js` are first values and are not
measured. At the time of writing nobody has run recordings of people through this tool, so no
accuracy figure exists for People. It becomes a measurement only when real, consenting people
have been recorded and run through both steps, and even then a number describes the recordings
it came from, and nobody else.

| File | What it does |
|---|---|
| `voice_embed.py` | Step 1. A folder of recordings in, one file of speaker prints out, made by the app's own speaker code. |
| `score.js` | Step 2. Judges a prints file with the app's own matcher and prints the counts. |
| `speed.py` | How fast the speaker model is on this PC. Made sound only; needs no recording. |
| `benchlib.py` | Shared pieces: the folder, WAV reading, memory, the machine. |
| `test_bench.py` | Tests of the Python side. |

The tools read files, run the model on this PC and write a file. They send nothing anywhere, and
they never open the microphone or the camera.

## Consent comes first

- Record only people who agreed to it, for this purpose. Say what is recorded, that it is used to
  tune recognition on this PC, and that it is deleted afterwards. For a child, a parent agrees.
- The recordings and the prints file are biometric data. They stay on this PC: no upload, no
  mail, no chat, no cloud folder.
- The app keeps prints only sealed. This tool has to write them to a plain JSON file to score
  them. That file is as sensitive as the recordings.
- Use labels as folder names (`p01`, `p02`), not names. The labels and file names are printed in
  the report.
- `recordings/`, `results/`, `*.wav` and `*.prints.json` in this folder are ignored by git
  (`.gitignore` here). Recordings kept elsewhere must stay out of the repository too.
- Anyone can take their yes back at any time: delete their folder and make the prints file again.
- **When the measuring is done, delete the recordings, the prints file and any `--json` numbers
  file.** The text report holds labels, file names and scores, and no print: it can be kept.

## What to record

This tool does not record. Use any recorder that saves 16-bit PCM WAV, with the microphone the
app will use if you can: the microphone is one of the things being measured. Other formats must
be converted first (for example `ffmpeg -i in.m4a -ac 1 -c:a pcm_s16le out.wav`).

```
recordings/                 any folder; this name is ignored by git inside tools/identity-bench
  p01/                      one folder per person to enrol
    01.wav 02.wav ...       loose clips: no condition
    quiet/01.wav ...        a folder inside a person is a condition; its name is yours to choose
    tv-on/01.wav ...
  p02/ ...
  _unknown/                 people who are NOT enrolled (optional)
    g01/01.wav ...          a stranger with a label, with or without condition folders
    someone.wav             or a loose clip with no label
  _attack/                  playback attacks (optional)
    p01/phone/01.wav ...    a recording of p01 played back through a speaker and recorded again
```

- One clip is one stretch of speech by one person: a sentence or two. 16-bit PCM, mono or stereo
  (stereo is averaged), any sample rate.
- A person's clips are taken in name order: the loose files first, then each condition folder.
  Numbers sort as numbers (`clip2` before `clip10`).
- The first K clips of a person that give an enrolment print are that person's enrolment (K is 4
  unless you say otherwise). Every other clip is a probe. So name the enrolment clips to come
  first, or keep them in one condition folder and pass `--enrol-condition`.
- Enrolment clips should be what the app's own enrolment records: one sentence, 2 to 10 seconds
  (the app's limits at the time of writing). A clip needs at least 2 seconds of speech to enrol
  from, and at least 1.2 seconds to be a probe.
- Conditions are how plan section 9 asks for "the same rates per condition": another microphone,
  background noise, distance, Bengali and English. A probe counts under the condition it was
  recorded in.
- `_unknown` is for people from outside the household. Without it, strangers are measured only by
  leaving each enrolled person out in turn (see "Reading the report").
- `_attack/<person>/` holds a recording of that enrolled person played back (a phone, a speaker)
  and recorded by the PC's microphone.
- A folder with any other underscore name is not read, and step 1 says so. Files and folders
  starting with a dot are skipped.

How much: a rate is printed only with at least 5 people enrolled and at least 20 of their probes
judged. That is the floor for printing a percentage at all, not a target. More people, and more
probes of each in every condition, narrow the range printed beside each rate.

## Step 1: prints

```
voice-runtime/venv/Scripts/python.exe tools/identity-bench/voice_embed.py tools/identity-bench/recordings
```

(On Linux and macOS the engine's Python is `voice-runtime/venv/bin/python`.) The speaker model
must be installed: `node tools/fetch-offline-models.js --speaker`.

It writes `tools/identity-bench/results/<folder name>.prints.json` (`--out` chooses another
place) and prints a summary: the model, its load time, this process's memory, the clips found per
person, how many gave a print, and every clip that did not, with the reason.

Every clip is printed twice, by `jarvis_voice.speaker.embed`, the function the app calls:

- `print`: one print of the whole clip, the way an enrolment recording is printed.
- `probes`: the prints of live speech, the way the app's speaker tap makes them. A clip of 8
  seconds or more is cut into up to 4 windows, each printed by itself; only the first 30 seconds
  are used.

Reasons a clip gets no print, all the app's own: `too_short`, `too_quiet`, `too_loud` (clipped),
`no_print`. From the enrolment route: `bad_rate` (outside 8,000 to 48,000 Hz) and `too_long` (more
sound than the route takes: about 32 seconds at 16 kHz, 11 seconds at 48 kHz). From this tool:
`bad_file: ...` (not a 16-bit PCM WAV). Such a clip is not an error; step 2 counts it as "the app
would not have judged it".

## Step 2: score

```
node tools/identity-bench/score.js tools/identity-bench/results/recordings.prints.json
```

| Option | Meaning |
|---|---|
| `--enrol K` | Clips per person that enrol. Default: the fewest the app takes (4 for a voice, 3 for a face). Must be a number the app takes (voice 4 to 10, face 3 to 12). |
| `--enrol-condition <name>` | Take the enrolment clips from this condition only. |
| `--accept N` `--candidate N` `--margin N` `--coherence N` | Judge with these lines instead of the app's. This changes nothing in the app. |
| `--no-sweep` | Leave the sweep tables out. |
| `--out report.txt` | Also save the report. |
| `--json numbers.json` | Also save every count and one row per probe clip (its answer and scores, no print). |

Every decision is made by `electron/services/identity/match.js`: `prepareTemplates` and
`identify` at enrolment, `identify` for each probe, `scoreAgainst` and `cosine` for the plain
scores. `score.js` compares no two prints with arithmetic of its own, so it cannot drift from the
app. A test fails if the enrolment rules it repeats from `service.js` stop matching that file.

Enrolment follows the app, at the lines in use: the first K clips are prepared as the app prepares
them, a person whose K clips do not agree is refused, and so is a voice that is already enrolled
under another label. A refused person is not enrolled, so in that run their clips are a
stranger's. The report names each one and why. One difference from the app: the app refuses a
single recording that does not sound like the first and asks for it again, while this tool, which
cannot ask, refuses the person. Take that clip out (or rename it so that it sorts later) and run
step 2 again.

## Reading the report

Every figure is printed as a count of a count ("3 of 120"). A percentage and its 95% range are
added only when there is enough to carry one:

- With fewer than 5 people enrolled or fewer than 20 of their probes judged, the report prints
  counts only and the sentence "This is too little for a rate".
- A single line with fewer than 20 cases behind it says "too few for a rate", whatever the rest.
- The 95% range (Wilson) treats every probe as independent. Clips of one person are not, so the
  true uncertainty is wider than the range shown. Read it as the least doubt there is.

The sections:

- **IN THE FILE**: what was found, before any judging.
- **AT THE LINES IN USE**: who the app would enrol, then four groups.
  - *Probes of enrolled people*: right person; WRONG person (a false accept); not recognised (a
    false reject), split into "not sure" (two people too close), near but below the accept line,
    and nobody near.
  - *Probes of strangers* (`_unknown`, and people the app did not enrol): left unknown; near
    someone but not accepted; ACCEPTED as someone (a false accept).
  - *Enrolled people as strangers*: each probe judged once more with its own person taken out of
    the enrolled set. This is how a small household still yields stranger trials. "ACCEPTED as
    someone else" is a false accept.
  - *Played-back clips*: ACCEPTED as the person played back; accepted as someone else; not
    accepted. Nothing in the voice path tells a played-back voice from a live one, so do not
    expect these to be refused. The count is here so that it is written down, not guessed.
- **PER CONDITION** and **PER PERSON**: the same counts, split.
- **SCORES**: the plain scores behind the answers, with no line involved: same person, different
  people, played back, the five highest scores between different people (look here for one
  recording filed twice, or two people who sound alike), how well the windows of one long clip
  agree, and the equal-error point: the line at which same-person scores fall below it as often
  as different-person scores reach it.
- **SWEEPS**: the accept line, the candidate line and the margin, each moved by itself while the
  others stay. Every row enrols and judges everything again at that line.
- **SUGGESTED LINES**: see below.

## Suggested lines

Printed only when the plain scores come from at least 5 people, with at least 20 same-person and
20 different-person comparisons. Each line comes from a stated rule:

- `candidate`: the lower of the equal-error line and the lowest accept line that no stranger
  reached.
- `accept`: the higher of the two. No stranger of any kind (from `_unknown`, not enrolled, or an
  enrolled person left out) was accepted at it in these recordings.
- `margin`: kept as it is. Above a line no stranger reaches, no probe can go to the wrong person,
  so these recordings cannot set the margin. The report gives only what it costs: right answers
  turned into "not sure".
- `coherence`: kept. Setting it needs clips with two people in one stretch, which this tool does
  not score.

The suggested accept line is the strict reading of these recordings. If it costs too many right
answers, the accept sweep shows what each lower line would let through. "0 of N strangers
accepted" is not "never": the report prints how large the true share could still be. No lines are
suggested when a stranger scores as high as a person's own clips.

The tool changes nothing in the app. To use new lines, a person edits `DEFAULTS` in
`electron/services/identity/match.js` by hand, after reading the whole report with them
(`score.js <file> --accept .. --candidate .. --margin ..`), and writes down which recordings they
came from. Until then the comment there stays true: first values, not measured.

## Face prints

`score.js` takes face prints in the same file shape, and judges them with the face lines (2 to 8
readings per look, 128 numbers). There is no face export tool yet: the app never lets a face print
leave its sealed store, and a calibration export for consenting people is still to be built. Until
then the face part is tested with made-up vectors only.

## The prints file

```
{
  "format": "jarvis-identity-prints", "version": 1,
  "modality": "voice",                         or "face"
  "model": { "name": "...", "version": "192" },
  "items": [
    { "set": "enrolled",                       or "unknown", "attack"; "enrolled" when left out
      "person": "p01",                         may be "" in the unknown set
      "condition": "quiet",                    "" for none
      "file": "p01/quiet/01.wav",              a label for the report
      "print": [ ... ],                        one print of the whole sample, or null: what enrolment stores
      "probes": [ [ ... ], ... ] }             the readings judged together; [print] when left out
  ]
}
```

`voice_embed.py` also writes, for the record: `made`, `machine`, `app` (the app's own settings
that shaped the prints), `load` (seconds to import and to load the model), `memory_mb`, `notes`,
and per clip `rate`, `channels`, `secs`, `speech_secs`, `level_db`, `print_ms`, `probes_ms` and
the reason when there is no print. `score.js` reads only the fields shown above. For a face
export: `print` on the clips meant for enrolment, `probes` (the readings of one look) on the rest.

## Speed

```
voice-runtime/venv/Scripts/python.exe tools/identity-bench/speed.py [--runs 7] [--repeats 15] [--json out.json]
```

Each run is a fresh process, so the model loads from nothing every time. It reports the import
time, the model load time, the first print, one print from 2, 4 and 10 seconds of sound, the live
call on 10 seconds, and this process's memory before and after: the median over the runs with the
lowest and highest run. The load time of every run is listed as well, because it varies more
from run to run than the print times do. The sound is a made buzz, the model runs on one thread
as in the app.

The figures belong to the PC they were measured on, and to what else was running on it: write
both down with the numbers. Plan section 8 names the home PC as the low mark, so measure there
too. They are speed figures and say nothing about telling people apart.

Not measured here: the time from the end of speech to the label in the running app, start-up time
with People on and off, CPU while idle and while talking, battery (plan section 8). Those need the
app running.

## What this tool does not do

- It does not record, and it does not judge the quality of a consent.
- It does not test face and voice together (the "Ambiguous, never a guess" row of plan section 9),
  the rules, the PIN, or meeting notes (no diarization error rate).
- It does not detect a played-back voice or a photo. It counts how often one was accepted.
- It does not change a line in the app.

## Tests

```
node --test tests/node/identity-bench.test.js
voice-runtime/venv/Scripts/python.exe -m unittest discover -s tools/identity-bench -p "test_*.py"
```

The Node file works the arithmetic out by hand on small made-up cases, checks that every decision
is `match.js`'s own, runs the Python tests, and sends made sound through `voice_embed.py` and
`score.js` end to end (skipped when the voice runtime or the speaker model is missing). The made
sound is a buzz, not a voice: it checks the plumbing and measures nothing about people.
