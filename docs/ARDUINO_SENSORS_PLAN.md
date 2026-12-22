# Arduino and sensors: plan

Status: written 19 Dec 2026 as a plan (the owner: "plan kore rakho, pore kaj suru korbe"). **Built**
as A1-A6 in `136bd50` (merged to `main`): `electron/services/boards/`, the sketch in
`hardware/arduino/jarvis_board/jarvis_board.ino`, the engine side `jarvis-voice/jarvis_voice/boards.py`
and Settings > Devices > Boards. Off by default; not tried with a real board. Sections 2 and 6 below
are the state before the build, kept as the plan was written.

## 1. What the user gets

- **Ask a sensor.** "What's the temperature in my room?", "ghorer humidity koto?" Jarvis reads the
  value from a board on USB and answers.
- **Watch a sensor.** "Tell me when it goes above 50 degrees." This is a routine with a sensor
  condition, and the alert comes through the notification centre.
- **Control a pin, with a yes.** "Turn on the fan on the relay." Jarvis sends the command only after
  the user approves it. Nothing on the board changes on its own.
- **See the boards.** Settings > Devices lists each board: its port, its name, what it reports, and
  when it was last heard. It also has a "Forget" button.

## 2. What exists today

| Piece | Where | Use here |
| --- | --- | --- |
| Smart home over the network | `electron/services/home-assistant.js` | A board that already reports to Home Assistant needs no USB work: its sensors are already readable. |
| Routines and scheduled jobs | `routines.js`, `cron.js`, `context-reminders.js` | Basis for "watch a sensor" (a new kind of trigger). |
| Trusted devices and per-action permissions | `electron/services/devices/` | The pattern for "this board may do this" and for forgetting it. |
| One rule table (wave 2) | `electron/services/safety/` | A pin write is an action kind of its own, with "confirm" as its default. |
| Notifications, quiet hours | notification centre, `follow-ups.js` rules | Alerts from watched sensors. |
| Platform layer | `electron/platform` | Serial port names differ: COM3 on Windows, `/dev/ttyACM0` on Linux, `/dev/cu.usbmodem*` on macOS. |

There is no serial or USB code in Jarvis today. No serial library is in `package.json` or in the
engine's requirements.

## 3. Design

### A1. A small line protocol the user flashes once (S)

Jarvis ships its own short Arduino sketch, written fresh with no third-party sketch copied. It speaks
one JSON line at a time over serial, at 115200 baud:

- The board says hello: `{"jarvis":1,"board":"<name>","sensors":[...],"pins":[...]}`.
- It reports values: `{"t":<ms>,"temp":23.4,"hum":51}`, sent when asked and at a set interval.
- It receives commands: `{"set":"D7","value":1}`. It answers `{"ok":true}` or `{"ok":false,"error":"..."}`.

It is a plain protocol, so the user can extend the sketch. Firmata was considered but is not used:
it is larger, and its licence has to be checked before anything is shipped. Firmata may come later as
a second driver.

### A2. Serial service in main (M)

`electron/services/boards/`:

- It finds boards. It lists serial ports through the platform layer and opens only a port the user
  picked once in Settings. It never probes every port by itself, because writing to an unknown device
  can harm it.
- It reads the hello line, keeps the board's declared sensors and pins, and parses value lines. It has
  a size cap per line and a timeout, and a broken line is dropped.
- It reconnects after unplugging, with a backoff, and shows the true state ("not connected since
  14:02").
- Library: `serialport` (MIT, prebuilt for Electron). Its licence goes in
  `docs/LICENSING_AND_ATTRIBUTION.md` and its size goes in the SBOM before it is added.

### A3. Tools for the brain (S)

- `board_read(sensor)` returns the latest value with its time. A value older than a set age (first
  value: 30 s) is reported as stale, not as current.
- `board_list()` lists the boards and what each reports.
- `board_set(pin, value)` has its own action kind (`device_control`) in the rule table. Its default is
  **confirm**: an approval card shows the board, the pin and the value. From the phone it needs at
  least the same. A board's text, such as its name or an error line, is untrusted and never authorises
  anything.

### A4. Sensor triggers in routines (M)

A new trigger, "when `<sensor>` goes above, below or outside `<value>`":

- Hysteresis and a minimum time between alerts (first values: 2 % and 10 minutes).
- It only notifies or runs read-only steps by itself. A step that writes a pin still asks.
- Scheduled background jobs never touch the screen (owner rule).

### A5. Settings > Devices > Boards (S)

- Pick the port, give the board a name, and see its sensors and pins with live values.
- Choose which pins Jarvis may write. All are read-only by default.
- Forget a board.
- Text in English and Bangla.

### A6. Home Assistant path (S)

If the user already runs ESPHome or Home Assistant, Jarvis reads those sensors through
`home-assistant.js` instead of USB. Answers and triggers work the same way, whichever source a sensor
comes from.

## 4. Safety

- Nothing is written to a board without a yes, and pins are read-only until the user allows each one.
- Jarvis never opens a port the user did not choose.
- Local-only mode does not affect USB, which is local. A Home Assistant server outside the network is
  refused as usual.
- People: board control is limited to the people allowed `device_control` in People's rules.
- The emergency stop cancels any pin command that is waiting or repeating.

## 5. Testing

- A fake serial port in the tests (hello, values, broken lines, unplugging, slow board) covers parsing,
  reconnecting, stale values, triggers and approvals.
- **Owner's hand test**, which needs a real board: an Arduino Uno or Nano with a DHT22 or DS18B20 and
  one relay or LED. Flash the sketch, read the temperature by voice, set an alert, and switch the LED
  after the approval.

## 6. Order of work

1. A1 sketch and protocol, with A2 serial service and the fake port.
2. A3 tools, with the rule-table kind.
3. A5 Settings page.
4. A4 triggers.
5. A6 Home Assistant path.

## 7. Decisions for the owner (defaults in brackets)

1. Which board and sensors do you have? [an Uno or Nano with a DHT22, as the test target]
2. May Jarvis switch an allowed pin without asking, after a first yes, for low-risk things like an
   LED? [no: it asks every time]
3. Should alerts also go to the phone? [yes, through the existing phone push, when the phone is
   linked]
