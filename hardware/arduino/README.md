# Boards on USB: the Jarvis board sketch

`jarvis_board/jarvis_board.ino` turns an Arduino Uno or Nano into a small board the assistant can
read and, with your yes, switch. It reads a DHT22 (temperature and humidity) and offers two pins
that can be switched on and off: D7 (for a relay) and D13 (the LED on the board itself).

Status: written to the plan (`docs/ARDUINO_SENSORS_PLAN.md`, A1). It has not been compiled or
flashed in this repository yet; the first real test is the owner's hand test in section 5 of the plan.

## What you need

- An Arduino Uno or Nano (or a clone with a CH340 USB chip; Windows may need the CH340 driver).
- A DHT22 sensor (also sold as AM2302), with a 10 kΩ resistor between its data leg and 5 V if your
  module does not already have one.
- Optional: a relay module (5 V, one channel; most are active-low, see Wiring) or an LED with a 220 Ω
  resistor.
- A USB cable that carries data (some cables only charge).

## Wiring

| From | To |
| --- | --- |
| DHT22 VCC (+) | 5V |
| DHT22 GND (−) | GND |
| DHT22 DATA | D2 |
| Relay IN (optional) | D7 |
| Relay VCC / GND | 5V / GND |

### Active-low or active-high: check D7 before you use the relay

Most cheap one-channel 5 V relay modules (an SRD-05VDC relay with an optocoupler, often with a
"low level trigger" label or an `H/L` jumper) are **active-low**: the relay switches ON when IN is
LOW. The sketch is set up for that: `{"D7", 7, ACTIVE_LOW}` in `OUT_PINS`, so D7 is held HIGH (off)
from the moment the board starts. That matters because the board restarts every time the app opens
its port; with the wrong setting the relay would click on at every start.

Check it once before anything is connected to the relay's contacts:

1. Flash the sketch, plug the relay module in, and open the Serial Monitor (115200 baud, "Newline").
2. The board has just restarted: the relay must be **off** (its LED dark, no click).
3. Type `{"set":"D7","value":1}`: the relay clicks **on**. Type `{"set":"D7","value":0}`: it goes off.

If it is the other way round (on at start, off with value 1), your module is active-high: change the
line to `{"D7", 7, ACTIVE_HIGH}` and flash again. Use `ACTIVE_HIGH` too for an LED on D7 (D7 → 220 Ω
→ LED → GND). Every pin you add to `OUT_PINS` needs the same choice.

Mains voltage (230 V or 110 V) on a relay is dangerous. Only switch mains if you know how to do it
safely, with the relay in a closed box. For a first test use the LED on the board (D13): it needs
no wiring at all.

## Flash the sketch (once)

1. Install the **Arduino IDE** (version 2) from arduino.cc. No extra library is needed: the sketch
   reads the DHT22 by itself.
2. Open `hardware/arduino/jarvis_board/jarvis_board.ino` in the Arduino IDE.
3. Plug the board in. In **Tools > Board** choose *Arduino Uno* or *Arduino Nano*. For a Nano clone,
   if uploading fails, choose **Tools > Processor > ATmega328P (Old Bootloader)**.
4. In **Tools > Port** choose the board's port: `COM3` or similar on Windows, `/dev/ttyACM0` or
   `/dev/ttyUSB0` on Linux, `/dev/cu.usbmodem…` or `/dev/cu.usbserial…` on macOS.
   On Linux, if the port cannot be opened, add yourself to the `dialout` group
   (`sudo usermod -aG dialout $USER`, then log out and back in).
5. Press **Upload** (the arrow). Wait for "Done uploading".
6. Check it: open **Tools > Serial Monitor**, set it to **115200 baud** and "Newline". You should see
   a line starting with `{"jarvis":1,` and then a values line every 5 seconds, such as
   `{"t":6012,"temp":23.4,"hum":51.2}`. `null` instead of a number means the DHT22 was not read:
   check its wiring. Type `{"set":"D13","value":1}` and press Enter: the board's LED lights up and the
   board answers `{"ok":true}`.
7. **Close the Serial Monitor** (only one program can use the port at a time).

## Connect it in the app

1. Settings > Devices > Boards: switch **Use boards on USB** on (it is off until you do).
2. Under **Add a board**, choose the board's port from the list and press **Add**. Only the port you
   choose is ever opened; the app never tries other ports by itself.
3. The board shows "Connected" with its live values within a few seconds.
4. Every pin starts **read-only**. Tick the pins you want the assistant to be able to switch. Even then,
   it asks you on screen every time before it switches one.
5. Ask: "What's the temperature in my room?" or "ghorer humidity koto?". With a pin allowed:
   "Turn on the light on D13" (you are asked to approve first).

## Change the sketch

The protocol is plain JSON lines, so the sketch is easy to extend:

- **Name:** change `BOARD_NAME` (letters, digits and spaces).
- **Report interval:** change `REPORT_MS`.
- **Another switchable pin:** add a line to `OUT_PINS`, such as `{"D8", 8, ACTIVE_HIGH},` (or
  `ACTIVE_LOW` for an active-low relay, see Wiring). Pin names are `D0`–`D59` or `A0`–`A59`. The new
  pin is still read-only in the app until you allow it.
- **Another sensor:** give it a name of lowercase letters, digits and `_` (at most 24 characters, not
  `t`), add the name to the `"sensors"` list in `sendHello()` and its value to `sendValues()` as
  `,"name":value` (a number, `true`/`false`, or `null` when it could not be read).

The app accepts at most 16 sensors and 16 pins, lines of at most 512 bytes and about 40 lines a second;
anything else is dropped. A line it cannot read is never acted on.

## The protocol

One JSON object per line at 115200 baud, each line ending in a newline.

| Direction | Line | Meaning |
| --- | --- | --- |
| board → PC | `{"jarvis":1,"board":"Room board","sensors":["temp","hum"],"pins":["D7","D13"]}` | hello: sent at start and when asked |
| board → PC | `{"t":12345,"temp":23.4,"hum":51.2}` | values (`t` = milliseconds since the board started) |
| board → PC | `{"ok":true}` / `{"ok":false,"error":"unknown pin"}` | the answer to a `set` |
| PC → board | `{"hello":1}` | say hello again (sent once if no hello came after the port opened) |
| PC → board | `{"read":1}` | send the values now |
| PC → board | `{"set":"D7","value":1}` | switch a pin on (1) or off (0); the sketch turns that into HIGH or LOW per pin (`ACTIVE_LOW`) |

## Licence

Written for this project; no third-party sketch or library code is included.
