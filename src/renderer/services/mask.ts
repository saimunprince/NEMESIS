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
