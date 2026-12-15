import { describe, expect, it, vi } from 'vitest';
import { saveSkill } from './skills';

function ctx(existing: { name: string; whenToUse?: string }[], saveAnswer: unknown) {
  const invoke = vi.fn(async (channel: string, _args?: unknown) => {
    if (channel === 'skills-get-all') return { success: true, skills: existing.map((s) => ({ ...s, description: 'd', enabled: true, usable: true, problems: [] })) };
    if (channel === 'skills-save') return saveAnswer;
    throw new Error(channel);
  });
  return { invoke, ctx: { ipc: { invoke } as never, fetchImpl: vi.fn() as never, now: () => 0 } };
}

describe('save_skill (plan F5)', () => {
  it('makes a new skill through skills-save, with no original name', async () => {
    const { invoke, ctx: c } = ctx([], { success: true, folderName: 'weekly-report' });
    const res = await saveSkill.run({ name: 'weekly-report', description: 'Weekly report', steps: '1. Do it' }, c);
    expect(res.ok).toBe(true);
    const args = invoke.mock.calls.find((call) => call[0] === 'skills-save')?.[1] as Record<string, unknown>;
    expect(args).toMatchObject({ name: 'weekly-report', description: 'Weekly report', content: '1. Do it', whenToUse: '' });
    expect(args.originalName).toBeUndefined();
    expect(args.permissions).toBeUndefined();
  });

  it('changes an existing skill, keeping its "when to use"', async () => {
    const { invoke, ctx: c } = ctx([{ name: 'weekly-report', whenToUse: 'on Fridays' }], { success: true, folderName: 'weekly-report' });
    await saveSkill.run({ name: 'Weekly-Report', description: 'd', steps: 's' }, c);
    const args = invoke.mock.calls.find((call) => call[0] === 'skills-save')?.[1] as Record<string, unknown>;
    expect(args).toMatchObject({ originalName: 'weekly-report', whenToUse: 'on Fridays' });
  });

  it('says plainly when the user cancels the dialog or the app refuses', async () => {
    let res = await saveSkill.run({ name: 'a', description: 'd', steps: 's' }, ctx([], { error: 'Not saved: you cancelled.', cancelled: true }).ctx);
    expect(res.ok).toBe(false);
    expect(res.text).toContain('chose not to save');
    res = await saveSkill.run({ name: 'a', description: 'd', steps: 's' }, ctx([], { error: 'Keep the description short.' }).ctx);
    expect(res.text).toContain('Keep the description short.');
  });
});
