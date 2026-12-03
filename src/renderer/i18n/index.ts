import { en, type MessageKey } from './en';

/** The string table in use. Only English for now; Bangla gets its own file with the same keys. */
const table: Record<MessageKey, string> = en;

/** Look up a string and fill `{name}` placeholders. Unknown placeholders stay as they are. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const text = table[key] ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

export type { MessageKey };
