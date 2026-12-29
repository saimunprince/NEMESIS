// The System instrument, from Acts.cs Demo("system"): it has no sample contents; its values are live.
// App.cs feeds it every third senses tick (~1.35 s) while it is open: Instrument.Feed(reading) with cpu, ram, gpu (0..1) and heat text.
export function demoSystem(): Record<string, never> { return {}; }
