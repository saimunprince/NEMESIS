# Hand test checklist

What only a person at a real Windows 11 PC can verify. None of these has been verified; automated tests use fakes for the microphone, the camera, the phone and the installer. Tick a box only after you have seen it yourself, and write down the build (version and file hash) you tested.

Two rules before you start:

- Install on a PC that never had Jarvis. **Never run a packaged build on the development PC**: it uses the real profile (`%APPDATA%\jarvis`) and the real data folder.
- The installer is unsigned, so Windows SmartScreen will warn. That is expected today.

Build tested: ______________________  Date: ____________  Tester: ____________

## 1. Clean install

- [ ] 1.1 The PC has never had Jarvis: no `%APPDATA%\jarvis`, no `%APPDATA%\Jarvis\Memory`, no `Documents\Jarvis Data`.
- [ ] 1.2 `Jarvis-Setup-<version>.exe` installs without an error.
- [ ] 1.3 Jarvis starts from the Start menu and the window opens.
- [ ] 1.4 After closing and starting again, settings are still there.
- [ ] 1.5 Uninstall (Settings > Apps > Jarvis > Uninstall) removes the app, the Task Scheduler folder `\Jarvis` and the "start with Windows" entry. `%APPDATA%\jarvis` and `Documents\Jarvis Data` stay, as the README says.
- [ ] 1.6 Installing a newer build over an older one keeps settings, chats and memory.

## 2. First run and sign-in

- [ ] 2.1 The sign-in screen appears before anything else, and the interface does not open until you are signed in.
- [ ] 2.2 Signing in with a real account works and returns to the app.
- [ ] 2.3 The first-run steps (name, character, memory) finish and the home screen shows.
- [ ] 2.4 Adding a Gemini key under Settings, AI keys works; the key is shown masked afterwards.
- [ ] 2.5 Signing out closes the interface again.

## 3. Voice conversation

- [ ] 3.1 English: say a question, hear a spoken answer, see both in the chat.
- [ ] 3.2 Bangla: the same, in Bangla.
- [ ] 3.3 Interrupting Jarvis while it speaks stops the speech.
- [ ] 3.4 Ask for a real task ("open Notepad", "remember that ...") and check it really happened; a task that failed is not reported as done.
- [ ] 3.5 With the network off and a local model, the app says what it cannot do instead of hanging.

## 4. Wake word

- [ ] 4.1 With the wake word on, saying the name starts a conversation.
- [ ] 4.2 Ordinary talk in the room does not start one (leave it on for ten minutes).
- [ ] 4.3 Turning the wake word off stops the listener (the microphone indicator goes away).

## 5. Push-to-talk

- [ ] 5.1 Holding the push-to-talk key in the app records, releasing sends.
- [ ] 5.2 The same works while another program has the focus.
- [ ] 5.3 A very short press sends nothing.

## 6. Camera

- [ ] 6.1 Windows asks for camera permission the first time; refusing is handled with a clear message.
- [ ] 6.2 "What do you see?" describes what the camera shows.
- [ ] 6.3 The camera light goes off when the feature is not in use.

## 7. Face Lock

- [ ] 7.1 Enrol your face and set the 6-digit PIN.
- [ ] 7.2 Lock: the interface is covered and does nothing until unlocked.
- [ ] 7.3 Unlock with your face.
- [ ] 7.4 Another person's face does not unlock.
- [ ] 7.5 Unlock with the PIN; wrong PINs make the wait longer each time.
- [ ] 7.6 Turning Face Lock off asks for proof first.

## 8. Phone link

- [ ] 8.1 Pair a phone from Settings, Jarvis Remote; the PC asks you to confirm the phone.
- [ ] 8.2 Chat from the phone: a message gets an answer.
- [ ] 8.3 Call from the phone: two-way voice works; ending the call ends it on both sides.
- [ ] 8.4 To-do from the phone: add and tick a to-do; it shows on the PC.
- [ ] 8.5 Saving or deleting a note from the phone is refused with: "Your PC's safety rules do not allow this from a phone. Do it on the PC."
- [ ] 8.6 Changing the character from the phone is refused with the same message.
- [ ] 8.7 Removing the phone on the PC ends its access at once.

## 9. Reminders with the app closed

- [ ] 9.1 Set a reminder a few minutes ahead, close Jarvis completely, and the reminder still appears at the time.
- [ ] 9.2 The task is under Task Scheduler, folder `\Jarvis`, and is gone after it fired or was deleted in the app.

## 10. Memory backup mirror

- [ ] 10.1 With the switch on (Memory page; on by default), after a memory backup a copy appears under `Documents\Jarvis Data\memory-backups`.
- [ ] 10.2 With the switch off, no new copy appears there.

## 11. Switches

- [ ] 11.0 Ask Jarvis to save a way of working as a skill ("save this as a skill called test-skill"). A dialog on the PC shows the skill and asks to confirm; Cancel saves nothing, Save makes it appear in Skills.
- [ ] 11.05 Language: set the interface to Bangla (Settings, or the sign-in screen's language picker). Every screen is in Bangla straight after the window reloads, with no English flash; the sign-in screen and first-run setup switch language at once when it is picked; back to English works the same way.
- [ ] 11.1 Settings, Brain has "Remember ways that worked", off by default; it can be turned on and stays on after a restart.
- [ ] 11.2 Settings has no People section on a PC without the speaker model.
- [ ] 11.3 Settings, About says updates are not available yet, and offers no update button.
- [ ] 11.4 Settings, Safety shows Full trust as the mode of a new profile; switching the questions off asks in a Windows dialog, not in the page.

## 12. Emergency stop

- [ ] 12.1 Start a screen task, press Ctrl+Alt+Esc: the hands stop at once.
- [ ] 12.2 The Stop button in the chat stops an answer in progress and says what it could not stop, if anything.
- [ ] 12.3 After a stop, the next request works normally.

## 13. Safety questions

- [ ] 13.1 After Jarvis reads a web page, a command or file change it then wants to run asks first.
- [ ] 13.2 Asking Jarvis to send a file somewhere asks first, every time.
- [ ] 13.3 A refused question means the action does not happen.

## 14. Linux smoke (on an Ubuntu PC)

- [ ] 14.1 From a source checkout, as a normal user: `CI=true xvfb-run -a node tools/ci-smoke.js` exits 0 and saves a screenshot.
- [ ] 14.2 `pnpm start` opens the window on the real desktop (GNOME on Wayland).
- [ ] 14.3 The `.deb` from `pnpm dist:linux` installs and starts on a PC that never had Jarvis.

## Result

Items that failed, with what you saw:

```
```
