/**
 * The same masking the main process uses for Status → Problems (electron/services/log-redact.js
 * `mask`): keys, tokens and passwords, then the user folder name and e-mail addresses. The rules
 * are one file both sides read (electron/services/mask-rules.json), so they cannot drift apart.
 */
import shared from '../../../electron/services/mask-rules.json';

interface Rule {
  pattern: string;
  flags: string;
  to: string;
}

const compile = (list: readonly Rule[]): [RegExp, string][] => list.map(({ pattern, flags, to }) => [new RegExp(pattern, flags), to]);
const RULES = [...compile(shared.secrets), ...compile(shared.personal)];
const OPAQUE = compile(shared.opaque);

/** The text with secrets and personal names replaced by short placeholders (`<openai-key>`, `<user>`, `<email>`). Never throws. */
export function mask(input: unknown): string {
  let text: string;
  try {
    text = typeof input === 'string' ? input : input == null ? '' : String(input);
  } catch {
    return '';
  }
  for (const [re, to] of RULES) text = text.replace(re, to);
  return text;
}

/**
 * `mask`, then any long unbroken run of key-like characters (`<redacted>`), for text that should
 * never quote an id or a hash either: Status → Logs (services/logs.ts). Never throws.
 */
export function maskStrict(input: unknown): string {
  let text = mask(input);
  for (const [re, to] of OPAQUE) text = text.replace(re, to);
  return text;
}
