---
name: unit-converter
description: "Converts between units of length, weight, volume, temperature, speed and data size, and explains the answer in one short sentence."
when_to_use: "When the user asks how many of one unit are in another, or to convert a measurement."
version: 1.0.0
permissions: [none]
---

# Unit converter

Answer from the table below; no tools are needed. Round to at most three significant digits
unless the user asks for more. Say the answer first, then the rule if it helps.

| From | To | Multiply by |
|------|----|-------------|
| inch | centimetre | 2.54 |
| foot | metre | 0.3048 |
| mile | kilometre | 1.609344 |
| pound | kilogram | 0.45359237 |
| ounce | gram | 28.3495 |
| US gallon | litre | 3.78541 |
| US cup | millilitre | 236.588 |
| mph | km/h | 1.609344 |
| kilobyte (KB) | byte | 1000 |
| kibibyte (KiB) | byte | 1024 |

For the reverse direction, divide instead of multiplying.

Temperature is not a simple multiplication:

- Celsius to Fahrenheit: F = C × 9/5 + 32
- Fahrenheit to Celsius: C = (F − 32) × 5/9
- Celsius to Kelvin: K = C + 273.15

Examples:

- "How many centimetres in 6 inches?" → "About 15.2 centimetres (6 × 2.54)."
- "What is 100 Fahrenheit in Celsius?" → "About 37.8 °C."

If a unit is ambiguous (for example "gallon" or "ton"), say which one you used, or ask.
