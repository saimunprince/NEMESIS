# Privacy Policy

Last updated: 23 December 2026

This policy explains what the Jarvis desktop app (the "App") keeps on your computer, what it sends elsewhere and why, and what you can do about it. The App is made by [Company name] ("we", "us"). If you have questions, write to [contact email].

Words in square brackets, like [Company name], are details we have not filled in yet. This policy is not complete until they are filled in.

## 1. The short version

- Most of what the App knows about you stays on your computer: your chats, its memory, the people it knows, your reminders, your settings and its logs.
- The App does not sell your data. It does not show ads, and it has no advertising or analytics companies built in.
- The App's AI features run on AI services that **you** choose and pay for, with **your own** API keys (for example Google Gemini, Anthropic, OpenRouter or Groq), or on a local model on your own network (Ollama). What you ask the assistant goes to that service, under that service's own privacy terms.
- To use the App you sign in to an online account. That account keeps your email address, and it syncs your notes and to-dos so your phone can see them.
- Only if you turn on **Settings > Account > Share anonymous usage statistics** (it is off unless you turn it on), the App sends us short usage records about how the assistant's tasks went (counts, tool names, times). They never include what you said or what the assistant answered. See section 5.
- You can delete everything the App keeps on your computer with **Settings > Account > Delete all my data**. See section 9.

## 2. What the App keeps on your computer

All of this is stored in folders on your own computer. We do not receive it.

**Your profile folder.** On Windows this is `%APPDATA%\jarvis`. It holds:

- your chat history (`chats.json`, and `chats-archive.jsonl` for older chats once the history grows large);
- the assistant's memory: a database of things you told it and summaries of past conversations, with automatic daily, weekly and monthly backups;
- the API keys you entered, and your sign-in session. These are encrypted with your operating system's own protection (Windows DPAPI, the macOS Keychain, or the Linux secret service). If that protection is not available, the App refuses to save the key rather than store it unencrypted;
- your settings, reminders, routines, follow-ups, meeting notes you chose to keep, connected services, linked phones, and similar small files;
- the logs of the App and of its voice engine, and a security log. Logs are written to help fix problems; keys and passwords are removed from them;
- the records of the assistant's own work sessions (what it was asked and what it did), used to continue a conversation;
- the cookies and history of the App's built-in web browser;
- if you use the People feature (off unless you turn it on): the people you added, their face and voice templates (numbers computed from a face or voice, not photos or recordings), PIN records and the consents you gave.

**Other folders on your computer.**

- `%APPDATA%\Jarvis\Memory` and `%APPDATA%\Jarvis\Faces` (on Windows inside the profile folder above): the assistant's notes-style memory and, if you taught it faces, face templates with the photo they were learned from. Face data never leaves your computer. The face templates are encrypted with your operating system's protection (as for API keys); where that protection is not available, the App does not save a face at all. The photo itself is not encrypted (the same photo is also kept in your picture memories).
- `Documents\Jarvis Data`: the assistant's persona file, a memory notes file, skills you created, research reports and task records it wrote for you, and monthly usage counts (numbers of tokens and their cost, never the text).
- In your home folder, `.claude\scheduled_tasks.json`: the reminders the assistant's engine schedules for you.
- If you turned them on: scheduled tasks named `\Jarvis\reminder-*` (so a reminder can appear while the App is closed; only the reminder's ID is stored in the task, never its text), and a "start at sign-in" entry.
- Meeting recordings are kept only if you choose "Keep the recording".

## 3. What leaves your computer, and where it goes

### 3.1 Your AI providers (with your own keys)

When you talk to the assistant, type to it, or ask it to do something, the request and the context it needs are sent to the AI service you chose in Settings. Depending on your settings this can be Google (Gemini), Anthropic (Claude), OpenRouter, Groq, or a local Ollama server on your own network. That context can include:

- what you said or typed, and the conversation so far;
- relevant items from the assistant's memory;
- content the assistant reads to do the task: a file you asked about, a web page, an email you asked it to read, or a picture of your screen when the task needs one. Screen pictures are not taken while the App is locked or while a private window is in front;
- in voice mode with cloud speech (the default), your voice is streamed to Google Gemini Live on your own key to be understood and answered. With offline speech turned on, speech is recognised and spoken on your computer instead;
- the memory summary step, which sends recent conversation text (with passwords, codes and card numbers removed first) to a cloud AI provider whose key you saved (Google first, then OpenRouter, then Anthropic; this may not be the provider that answers you) to decide what is worth remembering. This step does not run when the assistant's brain is a local model, while memory is paused, or in Local-only mode.

These services process your data under their own terms and privacy policies, between you and them. We do not see this traffic and do not receive copies of it. You can avoid cloud AI entirely by using a local model and offline speech, or by turning on **Local-only mode** (Settings > Safety), which blocks the App from contacting anything outside your computer and local network.

### 3.2 Your online account

Signing in is required to use the App. The account service is run for us by Supabase (a hosted database provider). It keeps:

- your email address and, if you signed in with Google, the basic profile Google shares on sign-in (name and picture). The App asks Google for no other permissions for sign-in. Your password is sent once over an encrypted connection and is never stored by the App;
- your notes and to-dos, so they sync to your phone. Notes and to-dos you made before signing in are uploaded once, at your first sign-in;
- the devices that use your licence: a device ID (a one-way fingerprint made from your disk's serial number, not the serial itself) and a label made from the kind of system and a short code derived from that ID (for example "Windows PC · 3f9a"), so you can tell your devices apart. Your computer's name is not sent;
- if you link a phone: the information needed to connect the phone to your computer and, if you allow notifications on the phone, its push subscription. While you are signed in, your computer announces itself to the account service with its device name, the assistant's name and the names of your characters; once a phone is linked, also the titles of your recent conversations, so the phone can list them;
- if you pay: your email, the payment method you chose and the payment proof picture you upload;
- if you send feedback: your rating and message, and your name, email or voice note only if you add them.

### 3.3 Usage records

See section 5.

### 3.4 Other services the App uses

- **Weather:** your approximate location (rounded to about 1 km), taken from the place you set or your time zone's main city, is sent to the Norwegian Meteorological Institute (api.met.no). Weather does not use your device's location service.
- **News cards:** the App fetches headlines from the GDELT Project. Nothing about you is sent.
- **Web search and research:** your search words go to Google (through your Gemini key), Anthropic (through your key), or DuckDuckGo. The built-in browser sends your browsing to the sites you visit, like any browser.
- **Maps and routes:** only if you add your own MapTiler or OpenRouteService key; map requests go to that service. The map's "show where I am" asks your device's location service once, only when you press it and allow it.
- **Mail and calendar:** only if you connect them, using your own Google or Microsoft sign-in. The App reads and, when you ask, writes mail and calendar events through that provider. Your sign-in token is stored encrypted on your computer.
- **Smart home and other connectors:** only those you set up (for example your own Home Assistant), at the address you enter.
- **Phone remote:** your phone and computer talk directly over your local network or a direct (peer-to-peer) connection. To find each other they use our account service and public Google STUN servers, which see only network addresses. Phone notifications go through your phone browser's own push service (for example Google, Apple or Mozilla) and contain only the notification text (at most 300 characters).
- **Skills:** if you install a skill from the internet, it is downloaded from the address shown (for example GitHub).

The App has no automatic updater in this version, no advertising, and no third-party analytics or crash-reporting service.

## 4. Microphone, camera and screen

- **Microphone:** used when you talk to the assistant, for the wake word if you turn it on, and for meeting notes you start. With cloud speech, your voice goes to your Google Gemini key as described in 3.1; with offline speech it stays on your computer. Silent parts of a meeting are never uploaded.
- **Camera:** used only for features you turn on: Face Lock, face recognition, gesture control and camera tools. Face Lock, face recognition and gesture control run entirely on your computer. A camera picture is sent to your AI provider only when you ask the assistant to look at something, or when Awareness takes a look, if you turned Awareness and its camera option on and agreed to them.
- **Screen:** a picture of your screen is sent to your AI provider when a task you asked for needs it (the assistant can take one picture to look at your screen even while Screen control is off; Screen control adds clicking and typing), when Awareness takes a look (off until you turn it on and agree to it), or continuously (one frame every two seconds) in Live mode, which is off until you turn it on and agree to it.

## 5. Usage records sent to us

**This is off unless you turn it on** under **Settings > Account > Share anonymous usage statistics**. While it is off, nothing described in this section is sent, and nothing is kept to be sent later. You can turn it off again at any time.

With it on, to help us understand whether the assistant works, the App sends us a short record after each task the assistant runs: the kind of task, whether it finished or failed and the kind of error, how many steps and tool calls it took, the names of the tools it used, and how long it took. Each record also carries the App version, your operating system's name and the device ID described in 3.2, and is linked to your account when you are signed in.

These records **never** contain what you said, what you typed, what the assistant answered, file contents, or anything it read for you.

They are sent in the background and dropped if your computer is offline. Local-only mode stops them even when the switch is on.

## 6. Why we use your data (legal bases)

- To provide the App and your account, and to sync your notes and to-dos: this is needed to perform our agreement with you.
- Usage records (section 5): your consent, given by turning on "Share anonymous usage statistics"; you can withdraw it at any time by turning the switch off.
- Payments and licences: to perform our agreement with you and to meet legal obligations such as keeping payment records.
- Optional features you turn on (People, Face Lock, Live mode, mail, connectors): your choice to use them. Where the law treats face or voice data as special data, it is processed only on your computer and only with your consent, which you can withdraw by turning the feature off and deleting the data.

## 7. How long data is kept

- Data on your computer stays until you delete it (individual items in the App, or everything with **Delete all my data**). Uninstalling the App does not delete your profile folder, so that a reinstall keeps your data; use Delete all my data first if you want it gone.
- Online account data is kept while your account exists. [Retention period for usage records, payment records and feedback after an account is closed.]

## 8. Sharing

We do not sell or rent your data. We share it only with the service providers that run parts of the service for us (Supabase for the account and sync; Cloudflare, which hosts the phone page), under contracts that limit their use of it, or when the law requires us to. The AI providers you choose are your own suppliers, not ours (see 3.1).

Data may be stored or processed outside your country. [Where the account service stores data, and the safeguards used for transfers.]

## 9. Your choices and rights

- **See and export:** the Memory page lets you see, correct and export the assistant's memory (**Export my memory**). Chats are shown under "Earlier". Settings > About can export a diagnostics file (with keys and personal paths removed) that you may send us if you ask for help.
- **Delete items:** you can forget single memories, chats, faces, people, reminders and connected services in the App.
- **Delete everything on this computer:** **Settings > Account > Delete all my data**. After you confirm (you type a word, and then confirm again), the App signs you out, removes its scheduled reminder tasks and its "start at sign-in" entry, and restarts; as it starts it deletes the profile folder's contents, the Memory and Faces folders, the `Documents\Jarvis Data` folder and the reminders in `.claude\scheduled_tasks.json`. This cannot be undone.
- **Delete your online account:** this cannot yet be done inside the App. Write to [contact email] and we will delete your account and the notes, to-dos, feedback, device and usage records linked to it, except what the law requires us to keep (such as payment records).
- **Stop data leaving your computer:** use a local model and offline speech, or turn on Local-only mode.

Depending on where you live you may have the right to access, correct, delete, restrict or object to our processing of your data, to data portability, and to complain to your data protection authority. To use these rights, write to [contact email].

## 10. Security

Keys and the sign-in session are encrypted with your operating system's protection. Connections to online services use encryption (HTTPS). The App's windows are isolated from each other and from web content, and the assistant asks before it acts on instructions found in outside content (such as a web page or an email). No system is perfectly secure; keep your computer's own account protected.

Some data on your computer is not encrypted by the App (for example the chat history, the memory database and the photo a face was learned from); it is protected by your computer's user account. Anyone who can sign in to your computer account may be able to read it.

## 11. Children

The App is not meant for children under 13 (or the minimum age in your country), and we do not knowingly collect their data. [Adjust to the markets where the App is sold.]

## 12. Changes

If we change this policy we will update the date at the top and, for important changes, tell you in the App or by email.

## 13. Contact

[Company name], [company address]. Email: [contact email].
