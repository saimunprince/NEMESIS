import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { SkillSummary } from '../../types/ipc';
import { SkillsPage } from './SkillsPage';
import { STARTER_SKILLS } from './starters';
import { EMPTY_FORM, checkForm, formFromContent, saveArgs, skillState, slugOf, toggled } from './logic';

describe('skills logic', () => {
  it('makes folder names like the library does', () => {
    expect(slugOf('Weekly Report!')).toBe('weekly-report');
    expect(slugOf('  Café  notes ')).toBe('cafe-notes');
    expect(slugOf('***')).toBe('');
  });

  it('checks the form before the save dialog', () => {
    expect(Object.keys(checkForm(EMPTY_FORM)).sort()).toEqual(['content', 'description', 'name']);
    const ok = { ...EMPTY_FORM, name: 'x', description: 'd', content: 'do it' };
    expect(checkForm(ok)).toEqual({});
    expect(checkForm({ ...ok, version: 'one' }).version).toMatch(/1\.2\.0/);
    expect(checkForm({ ...ok, minApp: '>= 1.2' })).toEqual({});
    expect(checkForm({ ...ok, minApp: 'soon' }).minApp).toBeTruthy();
  });

  it('builds skills-save arguments in the library order', () => {
    const args = saveArgs({ ...EMPTY_FORM, name: 'My Skill', description: ' d ', content: 'c', permissions: ['web', 'read_files'], platforms: ['linux', 'win32'], minApp: '1.0.0' }, 'old-name');
    expect(args).toEqual({ name: 'my-skill', description: 'd', whenToUse: '', content: 'c', version: '1.0.0', permissions: ['read_files', 'web'], requires: { app: '1.0.0', platforms: ['win32', 'linux'] }, originalName: 'old-name' });
    expect(saveArgs({ ...EMPTY_FORM, name: 'a', description: 'd', content: 'c' }, null)).not.toHaveProperty('originalName');
  });

  it('reads a stored skill into the form; a missing version stays empty', () => {
    const f = formFromContent({ success: true, content: 'body', metadata: { name: 'a', description: 'd' }, enabled: true, usable: true, problems: [], version: '0.0.0', permissions: ['shell'], requires: { app: '', platforms: ['win32'] } });
    expect(f).toMatchObject({ name: 'a', content: 'body', version: '', permissions: ['shell'], platforms: ['win32'] });
  });

  it('labels the state', () => {
    expect(skillState({ enabled: false, usable: false, problems: [] }).label).toBe('Off');
    expect(skillState({ enabled: true, usable: false, problems: ['x'] }).label).toBe('Needs a fix');
    expect(skillState({ enabled: true, usable: true, problems: [] }).label).toBe('On');
    expect(toggled(['a'], 'b', true)).toEqual(['a', 'b']);
    expect(toggled(['a', 'b'], 'a', false)).toEqual(['b']);
  });
});

const skills: SkillSummary[] = [
  { name: 'weekly-report', description: 'Writes my weekly report', enabled: true, usable: true, problems: [], warnings: [], version: '1.2.0', permissions: ['read_files', 'shell'], needsConfirmation: true },
  { name: 'broken', description: 'Old one', enabled: true, usable: false, problems: ['It needs Jarvis 9.0.0 or newer.'], warnings: [], version: '0.0.0', permissions: [] },
];

function setup(answers: Record<string, unknown> = {}) {
  const bridge = fakeBridge({
    'skills-get-all': { success: true, skills },
    'skills-load-content': ({ name }: { name: string }) => {
      const s = skills.find((x) => x.name === name)!;
      return { success: true, content: `Steps for ${name}`, metadata: { name, description: s.description, whenToUse: '' }, enabled: s.enabled, usable: s.usable, problems: s.problems, warnings: [], version: s.version, permissions: s.permissions, requires: { app: '', platforms: [] } };
    },
    'skills-save': (args: { name: string }) => ({ success: true, folderName: args.name }),
    'skills-delete': { success: true },
    'skills-toggle': { success: true },
    ...answers,
  });
  const user = userEvent.setup();
  render(<SkillsPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} />);
  return { ...bridge, user };
}

describe('starter skills (plan D9)', () => {
  it('every starter passes the form check and declares its permissions', () => {
    for (const k of STARTER_SKILLS) {
      expect(checkForm(k)).toEqual({});
      expect(k.permissions.length).toBeGreaterThan(0);
      expect(slugOf(k.name)).toBe(k.name);
    }
  });

  it('offers the starters the user does not have, and Add goes through the normal save', async () => {
    const { user, invoke } = setup();
    expect(await screen.findByText('Starter skills')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add the research skill' }));
    await user.click(screen.getByRole('button', { name: 'Save…' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('skills-save', expect.objectContaining({ name: 'research', permissions: ['web', 'memory'] })),
    );
  });
});

describe('Skills page', () => {
  it('lists skills with state, version and permission badges', async () => {
    setup();
    const row = (await screen.findByText('weekly-report')).closest('li')!;
    expect(within(row).getByText('On')).toBeTruthy();
    expect(within(row).getByText('v1.2.0')).toBeTruthy();
    expect(within(row).getByText('Powerful')).toBeTruthy();
    expect(within(row).getByText('2 permissions')).toBeTruthy();
    expect(within(screen.getByText('broken').closest('li')!).getByText('Needs a fix')).toBeTruthy();
  });

  it('turns a skill off', async () => {
    const { user, invoke } = setup();
    await user.click(await screen.findByLabelText('weekly-report on'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('skills-toggle', { name: 'weekly-report', enabled: false }));
  });

  it('shows problems in the editor', async () => {
    const { user } = setup();
    await user.click(await screen.findByText('broken'));
    expect(await screen.findByText('It needs Jarvis 9.0.0 or newer.')).toBeTruthy();
  });

  it('"When to use" stops at the 500 characters the library accepts (no confirm for a save it refuses)', async () => {
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: /New skill/ }));
    expect((screen.getByLabelText(/When to use/) as HTMLInputElement).maxLength).toBe(500);
  });

  it('creates a new skill through skills-save', async () => {
    const { user, invoke } = setup();
    await user.click(await screen.findByRole('button', { name: /New skill/ }));
    await user.click(screen.getByRole('button', { name: 'Save…' }));
    expect(await screen.findByText('Fix the marked fields first.')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('skills-save', expect.anything());
    await user.type(screen.getByLabelText('Name'), 'Morning Brief');
    expect(screen.getByText('Saved as morning-brief')).toBeTruthy();
    await user.type(screen.getByLabelText('Description'), 'Reads my day out');
    await user.type(screen.getByLabelText('Instructions'), 'Say the date.');
    await user.click(screen.getByLabelText(/Use the internet/));
    await user.click(screen.getByRole('button', { name: 'Save…' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('skills-save', expect.objectContaining({ name: 'morning-brief', description: 'Reads my day out', content: 'Say the date.', permissions: ['web'] })),
    );
    expect(await screen.findByText(/Saved morning-brief\. The assistant can use it/)).toBeTruthy();
  });

  it('after a save under the same name the editor reads the skill again', async () => {
    let fixed = false;
    const { user, invoke } = setup({
      'skills-load-content': ({ name }: { name: string }) => ({ success: true, content: fixed ? 'Steps, fixed' : 'Steps', metadata: { name, description: 'Old one', whenToUse: '' }, enabled: true, usable: fixed, problems: fixed ? [] : ['It needs Jarvis 9.0.0 or newer.'], warnings: [], version: '', permissions: [], requires: { app: '', platforms: [] } }),
      'skills-save': (args: { name: string }) => {
        fixed = true;
        return { success: true, folderName: args.name };
      },
    });
    await user.click(await screen.findByText('broken'));
    expect(await screen.findByText('It needs Jarvis 9.0.0 or newer.')).toBeTruthy();
    await user.type(screen.getByLabelText('Instructions'), ', fixed');
    await user.click(screen.getByRole('button', { name: 'Save…' }));
    expect(await screen.findByText(/Saved broken\./)).toBeTruthy();
    expect(invoke.mock.calls.filter(([c]) => c === 'skills-load-content')).toHaveLength(2);
    expect(screen.queryByText('It needs Jarvis 9.0.0 or newer.')).toBeNull();
    expect((screen.getByRole('button', { name: 'Save…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('reports a save cancelled in the confirmation window', async () => {
    const { user } = setup({ 'skills-save': { error: 'Not saved: you cancelled.', cancelled: true } });
    await user.click(await screen.findByText('weekly-report'));
    const desc = await screen.findByLabelText('Description');
    await user.type(desc, ' now');
    await user.click(screen.getByRole('button', { name: 'Save…' }));
    expect(await screen.findByText(/you cancelled in the confirmation window/)).toBeTruthy();
  });

  it('deletes only after confirming', async () => {
    const { user, invoke } = setup();
    await user.click(await screen.findByText('weekly-report'));
    await user.click(await screen.findByRole('button', { name: /Delete/ }));
    expect(invoke).not.toHaveBeenCalledWith('skills-delete', expect.anything());
    await user.click(within(screen.getByRole('group', { name: /Delete weekly-report\?/ })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('skills-delete', { name: 'weekly-report' }));
  });
});

describe('undo a skill change (plan D4)', () => {
  it('offers undo only when an earlier version is kept, and reads the skill again after it', async () => {
    let back = false;
    const { user, invoke } = setup({
      'skills-load-content': ({ name }: { name: string }) => ({
        success: true, content: back ? 'Old steps' : 'New steps', metadata: { name, description: 'Writes my weekly report', whenToUse: '' },
        enabled: true, usable: true, problems: [], warnings: [], hasPrevious: name === 'weekly-report' && !back,
      }),
      'skills-undo': () => {
        back = true;
        return { success: true };
      },
    });
    await user.click(await screen.findByText('broken'));
    await screen.findByLabelText('Instructions');
    expect(screen.queryByRole('button', { name: /Undo last change/ })).toBeNull();
    await user.click(screen.getByText('weekly-report'));
    await user.click(await screen.findByRole('button', { name: /Undo last change/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('skills-undo', { name: 'weekly-report' }));
    expect(await screen.findByText('The earlier version is back.')).toBeTruthy();
    expect((screen.getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe('Old steps');
    expect(screen.queryByRole('button', { name: /Undo last change/ })).toBeNull();
  });

  it('says so when the undo is cancelled in the confirmation window', async () => {
    const { user } = setup({
      'skills-load-content': ({ name }: { name: string }) => ({ success: true, content: 'Steps', metadata: { name, description: 'x', whenToUse: '' }, enabled: true, usable: true, problems: [], warnings: [], hasPrevious: true }),
      'skills-undo': { error: 'Not changed: you cancelled.', cancelled: true },
    });
    await user.click(await screen.findByText('weekly-report'));
    await user.click(await screen.findByRole('button', { name: /Undo last change/ }));
    expect(await screen.findByText(/you cancelled in the confirmation window/)).toBeTruthy();
  });
});
