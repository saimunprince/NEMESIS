import type { ObjectSchema, PropSchema } from './types';

export type Checked = { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

/**
 * Strict argument check against a tool's schema: an object, every required field present, every
 * field of the declared type (enum / length / range respected), and nothing undeclared.
 * Strings are trimmed; integers given as whole-number strings are accepted (models do that).
 */
export function validateArgs(schema: ObjectSchema, raw: unknown): Checked {
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Arguments must be an object.' };
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(schema.properties, key)) return { ok: false, error: `Unknown argument "${key}".` };
  }
  for (const [key, prop] of Object.entries(schema.properties)) {
    const value = input[key];
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim() && prop.type === 'string')) {
      if (schema.required?.includes(key)) return { ok: false, error: `"${key}" is required.` };
      continue;
    }
    const checked = checkProp(key, prop, value);
    if (!checked.ok) return checked;
    out[key] = checked.value;
  }
  return { ok: true, args: out };
}

function checkProp(key: string, prop: PropSchema, value: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  switch (prop.type) {
    case 'string': {
      if (typeof value !== 'string') return { ok: false, error: `"${key}" must be text.` };
      const text = value.trim();
      if (prop.maxLength !== undefined && text.length > prop.maxLength) return { ok: false, error: `"${key}" is too long (at most ${prop.maxLength} characters).` };
      if (prop.enum && !prop.enum.includes(text)) return { ok: false, error: `"${key}" must be one of: ${prop.enum.join(', ')}.` };
      return { ok: true, value: text };
    }
    case 'boolean':
      if (typeof value !== 'boolean') return { ok: false, error: `"${key}" must be true or false.` };
      return { ok: true, value };
    case 'number':
    case 'integer': {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, error: `"${key}" must be a number.` };
      if (prop.type === 'integer' && !Number.isInteger(n)) return { ok: false, error: `"${key}" must be a whole number.` };
      if (prop.minimum !== undefined && n < prop.minimum) return { ok: false, error: `"${key}" must be at least ${prop.minimum}.` };
      if (prop.maximum !== undefined && n > prop.maximum) return { ok: false, error: `"${key}" must be at most ${prop.maximum}.` };
      return { ok: true, value: n };
    }
    default:
      return { ok: false, error: `"${key}" has an unsupported type.` };
  }
}
