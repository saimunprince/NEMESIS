// Jarvis board sketch: a DHT22 (temperature, humidity) and two switchable pins, over USB serial.
// docs/ARDUINO_SENSORS_PLAN.md A1; the app's side is electron/services/boards/protocol.js.
// Written fresh for this project; no third-party sketch or library is used (the DHT22 is read
// directly, below). Board: Arduino Uno or Nano (ATmega328P). Flash it once: see README.md.
//
// One JSON object per line, 115200 baud, "\n" at the end of every line.
//   board -> PC   {"jarvis":1,"board":"Room board","sensors":["temp","hum"],"pins":["D7","D13"]}
//                 {"t":12345,"temp":23.4,"hum":51.2}        (null when the sensor could not be read)
//                 {"ok":true}  or  {"ok":false,"error":"unknown pin"}
//   PC -> board   {"hello":1}   {"read":1}   {"set":"D7","value":1}
//
// The board says hello when it starts (opening the port restarts an Uno or Nano) and when asked.
// It sends its values every REPORT_MS and when asked. Only the pins in OUT_PINS can be written;
// they start OFF every time the board starts (and opening the port restarts an Uno or Nano). "Off"
// is LOW for a normal pin and HIGH for an ACTIVE_LOW pin (most cheap relay modules switch ON when
// their IN is LOW). Value 1 always means on, 0 off. To add a sensor or a pin, see README.md.

#include <Arduino.h>

// ── Your settings ──────────────────────────────────────────────────────────
const char BOARD_NAME[] = "Room board";     // shown in the app; letters, digits and spaces
const unsigned long REPORT_MS = 5000;       // values every 5 s (first value, change freely)
const uint8_t DHT_PIN = 2;                  // the DHT22's data leg (with a 10k pull-up to 5V)

const char SENSOR_TEMP[] = "temp";          // degrees Celsius
const char SENSOR_HUM[] = "hum";            // relative humidity, %

const bool ACTIVE_HIGH = false;             // on = HIGH: an LED (pin -> resistor -> LED -> GND), most MOSFET boards
const bool ACTIVE_LOW = true;               // on = LOW: most 1-channel 5 V relay modules (SRD-05VDC with an optocoupler)

struct OutPin {
  const char *name;
  uint8_t pin;
  bool activeLow;
};
// The pins the app may ask to switch. The user still has to allow each one in the app.
// CHECK D7 against your module before you connect anything to the relay's contacts: README.md, Wiring.
const OutPin OUT_PINS[] = {
  {"D7", 7, ACTIVE_LOW},     // a relay module's IN (set ACTIVE_HIGH for an LED or an active-high module)
  {"D13", 13, ACTIVE_HIGH},  // the LED on the board itself
};
const uint8_t OUT_COUNT = sizeof(OUT_PINS) / sizeof(OUT_PINS[0]);

// ── Protocol ───────────────────────────────────────────────────────────────
const uint8_t LINE_MAX = 63;                // commands are short; longer lines are refused
const unsigned long DHT_GAP_MS = 2000;      // a DHT22 must rest 2 s between reads
const uint32_t NO_EDGE = 0xFFFFFFFFUL;

char line[LINE_MAX + 1];
uint8_t lineLen = 0;
bool lineTooLong = false;
unsigned long lastReport = 0;
unsigned long lastDht = 0;
bool dhtOk = false;
float lastTemp = 0;
float lastHum = 0;

// How long the DHT line stays at `level`, in microseconds; NO_EDGE when it does not change in time.
uint32_t levelTime(uint8_t level, uint16_t limitUs) {
  uint32_t start = micros();
  while (digitalRead(DHT_PIN) == level) {
    if (micros() - start > limitUs) return NO_EDGE;
  }
  return micros() - start;
}

// Read the DHT22 once. Interrupts stay on (so serial input is not lost); a bit spoiled by them is
// caught by the checksum and the next read tries again.
bool readDht22(float &temp, float &hum) {
  uint8_t data[5] = {0, 0, 0, 0, 0};
  pinMode(DHT_PIN, OUTPUT);
  digitalWrite(DHT_PIN, LOW);
  delay(2);                                   // start signal: at least 1 ms low
  pinMode(DHT_PIN, INPUT_PULLUP);             // let go: the line goes high
  bool ok = levelTime(HIGH, 200) != NO_EDGE   // the sensor answers by pulling low...
         && levelTime(LOW, 200) != NO_EDGE    // ...for about 80 us
         && levelTime(HIGH, 200) != NO_EDGE;  // ...then high for about 80 us
  for (uint8_t i = 0; ok && i < 40; i++) {
    uint32_t low = levelTime(LOW, 200);       // every bit starts with about 50 us low
    uint32_t high = levelTime(HIGH, 200);     // then about 27 us high for a 0, 70 us for a 1
    if (low == NO_EDGE || high == NO_EDGE) {
      ok = false;
      break;
    }
    data[i / 8] <<= 1;
    if (high > low) data[i / 8] |= 1;
  }
  if (!ok) return false;
  if ((uint8_t)(data[0] + data[1] + data[2] + data[3]) != data[4]) return false;
  hum = ((uint16_t)data[0] << 8 | data[1]) * 0.1f;
  temp = ((uint16_t)(data[2] & 0x7F) << 8 | data[3]) * 0.1f;
  if (data[2] & 0x80) temp = -temp;
  return hum >= 0 && hum <= 100 && temp > -40.5f && temp < 80.5f;
}

void freshDht() {
  if (lastDht != 0 && millis() - lastDht < DHT_GAP_MS) return;  // too soon: keep the last values
  lastDht = millis();
  float t, h;
  dhtOk = readDht22(t, h);
  if (dhtOk) {
    lastTemp = t;
    lastHum = h;
  }
}

void sendHello() {
  Serial.print(F("{\"jarvis\":1,\"board\":\""));
  Serial.print(BOARD_NAME);
  Serial.print(F("\",\"sensors\":[\""));
  Serial.print(SENSOR_TEMP);
  Serial.print(F("\",\""));
  Serial.print(SENSOR_HUM);
  Serial.print(F("\"],\"pins\":["));
  for (uint8_t i = 0; i < OUT_COUNT; i++) {
    if (i) Serial.print(',');
    Serial.print('"');
    Serial.print(OUT_PINS[i].name);
    Serial.print('"');
  }
  Serial.print(F("]}\n"));
}

void sendValues() {
  freshDht();
  Serial.print(F("{\"t\":"));
  Serial.print(millis());
  Serial.print(F(",\""));
  Serial.print(SENSOR_TEMP);
  Serial.print(F("\":"));
  if (dhtOk) Serial.print(lastTemp, 1); else Serial.print(F("null"));
  Serial.print(F(",\""));
  Serial.print(SENSOR_HUM);
  Serial.print(F("\":"));
  if (dhtOk) Serial.print(lastHum, 1); else Serial.print(F("null"));
  Serial.print(F("}\n"));
  lastReport = millis();
}

void answer(bool ok, const __FlashStringHelper *error) {
  if (ok) {
    Serial.print(F("{\"ok\":true}\n"));
    return;
  }
  Serial.print(F("{\"ok\":false,\"error\":\""));
  Serial.print(error);
  Serial.print(F("\"}\n"));
}

// After `key` (with its quotes) and a colon: a pointer to the value, spaces skipped; NULL when absent.
const char *valueAfter(const char *text, const char *key) {
  const char *at = strstr(text, key);
  if (!at) return NULL;
  at += strlen(key);
  while (*at == ' ') at++;
  if (*at != ':') return NULL;
  at++;
  while (*at == ' ') at++;
  return at;
}

// The level that switches an output pin on or off (value 1 = on, 0 = off), whatever its wiring.
uint8_t levelFor(const OutPin &out, bool on) {
  return (on != out.activeLow) ? HIGH : LOW;
}

// {"set":"D7","value":1}
void doSet(const char *text) {
  const char *at = valueAfter(text, "\"set\"");
  if (!at || *at != '"') return answer(false, F("bad command"));
  at++;
  char name[5];
  uint8_t n = 0;
  while (*at && *at != '"' && n < sizeof(name) - 1) name[n++] = *at++;
  name[n] = '\0';
  if (*at != '"') return answer(false, F("unknown pin"));
  const char *v = valueAfter(text, "\"value\"");
  if (!v || (v[0] != '0' && v[0] != '1') || (v[1] >= '0' && v[1] <= '9')) return answer(false, F("bad value"));
  for (uint8_t i = 0; i < OUT_COUNT; i++) {
    if (strcmp(name, OUT_PINS[i].name) == 0) {
      digitalWrite(OUT_PINS[i].pin, levelFor(OUT_PINS[i], v[0] == '1'));
      return answer(true, NULL);
    }
  }
  answer(false, F("unknown pin"));
}

void handleLine(const char *text) {
  if (strstr(text, "\"set\"")) doSet(text);
  else if (strstr(text, "\"read\"")) sendValues();
  else if (strstr(text, "\"hello\"")) sendHello();
  else answer(false, F("unknown command"));
}

void setup() {
  // Off before the pin becomes an output, so an active-low relay never clicks on at start.
  for (uint8_t i = 0; i < OUT_COUNT; i++) {
    digitalWrite(OUT_PINS[i].pin, levelFor(OUT_PINS[i], false));
    pinMode(OUT_PINS[i].pin, OUTPUT);
  }
  pinMode(DHT_PIN, INPUT_PULLUP);
  Serial.begin(115200);
  delay(1000);  // the DHT22 needs a moment after power-up
  sendHello();
  sendValues();
}

void loop() {
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      line[lineLen] = '\0';
      if (lineTooLong) answer(false, F("line too long"));
      else if (lineLen > 0) handleLine(line);
      lineLen = 0;
      lineTooLong = false;
    } else if (lineLen < LINE_MAX) {
      line[lineLen++] = c;
    } else {
      lineTooLong = true;
    }
  }
  if (millis() - lastReport >= REPORT_MS) sendValues();
}
