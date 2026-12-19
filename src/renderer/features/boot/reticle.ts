/**
 * The start-up reticle and the name that resolves with it (BootSequence.tsx). Both follow the share
 * of real checks that have answered; nothing here is timed or invented. Our own design; the Iron Man
 * styled boot of adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), src/ui/Boot.tsx, gave the idea of
 * rings closing in on the centre as the name resolves.
 */

/** Rings from the inside out: radius (viewBox units), dash pattern, and how far each turns while closing. */
export const RETICLE_RINGS: readonly { r: number; dash: string; turn: number }[] = [
  { r: 58, dash: '2 6', turn: -90 },
  { r: 66, dash: '28 10 4 10', turn: 60 },
  { r: 88, dash: '1 3', turn: -40 },
  { r: 95, dash: '60 18', turn: 120 },
];

/** How large ring `i` is drawn at a share of answers: wide apart at 0, home at 1; outer rings travel further. */
export function ringScale(i: number, share: number): number {
  const s = Math.min(1, Math.max(0, share));
  const ease = 1 - (1 - s) ** 3;
  return 1 + (0.35 + 0.12 * i) * (1 - ease);
}

/** The name as letters, the first `share` of them lit (spaces are never "lit"; they only space). */
export function nameLetters(name: string, share: number): { char: string; lit: boolean }[] {
  const chars = Array.from(String(name || '').toUpperCase());
  const real = chars.filter((c) => c.trim()).length;
  const lit = Math.round(Math.min(1, Math.max(0, share)) * real);
  let seen = 0;
  return chars.map((char) => {
    if (!char.trim()) return { char, lit: false };
    seen += 1;
    return { char, lit: seen <= lit };
  });
}
