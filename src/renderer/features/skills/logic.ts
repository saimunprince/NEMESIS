/**
 * The Skills page's form rules, without React: an empty form, a form filled from a stored skill,
 * the checks the main process will make (so mistakes show before the save dialog), and the
 * skills-save arguments.
 */
import type { SkillContent, SkillPermission, SkillPlatform, SkillSaveArgs, SkillSummary } from '../../types/ipc';

export const PERMISSIONS: readonly { id: SkillPermission; label: string; risky?: boolean }[] = [
  { id: 'read_files', label: 'Read your files' },
  { id: 'write_files', label: 'Change or create files', risky: true },
  { id: 'shell', label: 'Run commands on this PC', risky: true },
  { id: 'web', label: 'Use the internet' },
  { id: 'screen', label: 'See your screen' },
  { id: 'memory', label: 'Use what Jarvis remembers about you' },
  { id: 'messages', label: 'Read or send messages' },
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
  if (!f.name.trim()) errors.name = 'Give the skill a name.';
  else if (!slugOf(f.name)) errors.name = 'Use letters or numbers in the name.';
  if (!f.description.trim()) errors.description = 'Add a description, so the assistant knows when to use it.';
  if (!f.content.trim()) errors.content = 'Add instructions: the steps the assistant should follow.';
  else if (new TextEncoder().encode(f.content).length > 200 * 1024) errors.content = 'The instructions are too long (over 200 KB).';
  if (f.version.trim() && !SEMVER.test(f.version.trim())) errors.version = 'The version must look like 1.2.0.';
  if (f.minApp.trim() && !SEMVER.test(f.minApp.trim().replace(/^>=\s*/, ''))) errors.minApp = 'The minimum Jarvis version must look like 1.2.0.';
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
  if (!s.enabled) return { label: 'Off', tone: 'plain' };
  if (!s.usable || (s.problems && s.problems.length)) return { label: 'Needs a fix', tone: 'bad' };
  return { label: 'On', tone: 'good' };
}

export function errorText(res: unknown, fallback: string): string {
  if (!res || typeof res !== 'object') return fallback;
  const r = res as { error?: string; message?: string; code?: string };
  return r.error || r.message || fallback;
}
