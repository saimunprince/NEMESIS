/**
 * The Skills page's form rules, without React: an empty form, a form filled from a stored skill,
 * the checks the main process will make (so mistakes show before the save dialog), and the
 * skills-save arguments.
 */
import type { SkillContent, SkillPermission, SkillPlatform, SkillSaveArgs, SkillSummary } from '../../types/ipc';
import { t } from '../../i18n';

export const PERMISSIONS: readonly { id: SkillPermission; label: string; risky?: boolean }[] = [
  { id: 'read_files', get label() { return t('skills.perm.read_files'); } },
  { id: 'write_files', get label() { return t('skills.perm.write_files'); }, risky: true },
  { id: 'shell', get label() { return t('skills.perm.shell'); }, risky: true },
  { id: 'web', get label() { return t('skills.perm.web'); } },
  { id: 'screen', get label() { return t('skills.perm.screen'); } },
  { id: 'memory', get label() { return t('skills.perm.memory'); } },
  { id: 'messages', get label() { return t('skills.perm.messages'); } },
  { id: 'devices', get label() { return t('skills.perm.devices'); }, risky: true },
  { id: 'none', get label() { return t('skills.perm.none'); } },
];

export const PLATFORMS: readonly { id: SkillPlatform; label: string }[] = [
  { id: 'win32', label: 'Windows' },
  { id: 'darwin', label: 'macOS' },
  { id: 'linux', label: 'Linux' },
];

export interface SkillForm {
  name: string;
  description: string;
  whenToUse: string;
  content: string;
  version: string;
  permissions: SkillPermission[];
  platforms: SkillPlatform[];
  minApp: string;
}

export const EMPTY_FORM: SkillForm = { name: '', description: '', whenToUse: '', content: '', version: '1.0.0', permissions: [], platforms: [], minApp: '' };

export function formFromContent(c: SkillContent): SkillForm {
  const meta = c.metadata || ({} as SkillContent['metadata']);
  const req = c.requires || meta.requires || {};
  return {
    name: String(meta.name || ''),
    description: String(meta.description || ''),
    whenToUse: String(meta.whenToUse || ''),
    content: String(c.content || ''),
    // "0.0.0" is what the library reports for "no version": keep the field empty so a save adds nothing.
    version: ((v) => (v === '0.0.0' ? '' : v))(String(c.version || meta.version || '')),
    permissions: [...(c.permissions || meta.permissions || [])],
    platforms: [...(req.platforms || [])],
    minApp: String(req.app || ''),
  };
}

const SEMVER = /^v?\d{1,9}(\.\d{1,9}){0,2}(-[0-9A-Za-z.-]+)?$/;

/** The folder name the library will use (same rule as library.js `slugify`, written here for the preview). */
export function slugOf(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

export type FormErrors = Partial<Record<keyof SkillForm, string>>;

export function checkForm(f: SkillForm): FormErrors {
  const errors: FormErrors = {};
  if (!f.name.trim()) errors.name = t('skills.err.name');
  else if (!slugOf(f.name)) errors.name = t('skills.err.nameChars');
  if (!f.description.trim()) errors.description = t('skills.err.description');
  if (!f.content.trim()) errors.content = t('skills.err.content');
  else if (new TextEncoder().encode(f.content).length > 200 * 1024) errors.content = t('skills.err.contentLong');
  if (f.version.trim() && !SEMVER.test(f.version.trim())) errors.version = t('skills.err.version');
  if (f.minApp.trim() && !SEMVER.test(f.minApp.trim().replace(/^>=\s*/, ''))) errors.minApp = t('skills.err.minApp');
  return errors;
}

export function saveArgs(f: SkillForm, originalName: string | null): SkillSaveArgs {
  const args: SkillSaveArgs = {
    name: slugOf(f.name),
    description: f.description.trim(),
    whenToUse: f.whenToUse.trim(),
    content: f.content,
    version: f.version.trim(),
    permissions: PERMISSIONS.map((p) => p.id).filter((p) => f.permissions.includes(p)),
    requires: { app: f.minApp.trim(), platforms: PLATFORMS.map((p) => p.id).filter((p) => f.platforms.includes(p)) },
  };
  if (originalName) args.originalName = originalName;
  return args;
}

export function sameForm(a: SkillForm, b: SkillForm): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function toggled<T>(list: readonly T[], item: T, on: boolean): T[] {
  return on ? (list.includes(item) ? [...list] : [...list, item]) : list.filter((x) => x !== item);
}

/** The short state shown on each skill in the list. */
export function skillState(s: Pick<SkillSummary, 'enabled' | 'usable' | 'problems'>): { label: string; tone: 'good' | 'warn' | 'bad' | 'plain' } {
  if (!s.enabled) return { label: t('skills.state.off'), tone: 'plain' };
  if (!s.usable || (s.problems && s.problems.length)) return { label: t('skills.state.fix'), tone: 'bad' };
  return { label: t('skills.state.on'), tone: 'good' };
}

// UTF-8 punctuation that was read as Windows-1252 somewhere (a SKILL.md saved by another tool): "â€”" → "—".
const MOJIBAKE: readonly [string, string][] = [
  ['\u00e2\u20ac\u201d', '\u2014'], // â€” → —
  ['\u00e2\u20ac\u201c', '\u2013'], // â€“ → –
  ['\u00e2\u20ac\u2122', '\u2019'], // â€™ → ’
  ['\u00e2\u20ac\u02dc', '\u2018'], // â€˜ → ‘
  ['\u00e2\u20ac\u0153', '\u201c'], // â€œ → “
  ['\u00e2\u20ac\u009d', '\u201d'], // â€ + 0x9D → ”
  ['\u00e2\u20ac\u00a6', '\u2026'], // â€¦ → …
  ['\u00c2\u00a0', ' '], // Â + no-break space → space
];

/**
 * A skill's description as shown in the list: markdown bold markers ("** ", "**word**") taken off and
 * common mojibake put right. Display only: the user's SKILL.md is never rewritten.
 */
export function displayDescription(text: string | undefined | null): string {
  let out = String(text ?? '');
  for (const [bad, good] of MOJIBAKE) out = out.split(bad).join(good);
  // "â€" left on its own (its third byte lost) was a closing quote.
  out = out.replace(/\u00e2\u20ac(?![\u0080-\u203a])/g, '\u201d');
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/^\s*(?:\*\*|__)\s*/, '').replace(/\s*\*\*\s*$/, '');
  return out.trim();
}

export function errorText(res: unknown, fallback: string): string {
  if (!res || typeof res !== 'object') return fallback;
  const r = res as { error?: string; message?: string; code?: string };
  return r.error || r.message || fallback;
}
