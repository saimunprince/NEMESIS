import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { ReviewDraft } from '../../types/ipc';
import { MemoryPage } from './MemoryPage';
import { SkillsPage } from '../skills/SkillsPage';
import { formFromDraft, requestSkillDraft, takeSkillDraft } from '../skills/skillDraft';
import { OPEN_PAGE_EVENT } from '../character/CharacterRow';

// Plan D4: the look back after a task. Its setting (off by default) and the drafts it leaves.

const status = (review: { enabled: boolean; drafts: number }) => ({
  ok: true,
  enabled: true,
  ready: true,
  paused: false,
  stats: { memories: 0, candidates: 0, pinned: 0, sessions: 1, turns: 4, openIntentions: 0 },
  pinned: { count: 0, chars: 0, max: 12, maxChars: 1200 },
  embeddings: { enabled: false, state: 'off', model: 'nomic-embed-text', indexed: 0, total: 0, lastError: '' },
  digest: { enabled: true, hasModel: true, spentThisMonthUsd: 0, monthlyCapUsd: 1 },
  review,
});

const memoryDraft: ReviewDraft = { id: 'a1', kind: 'memory', at: 1, quote: 'totals in taka, not dollars', outside: false, text: 'Wants sales totals in taka.' };
const skillDraft: ReviewDraft = {
  id: 'b2',
  kind: 'skill',
  at: 2,
  quote: 'Every Monday collect my sales numbers',
  outside: true,
  name: 'weekly-sales',
  description: 'Collects the weekly sales from the shop sheets.',
  whenToUse: 'Every Monday.',
  steps: '1. Read the three shop sheets.\n2. Add the totals.',
};

function setup(review = { enabled: false, drafts: 0 }, drafts: ReviewDraft[] = []) {
  let current = { ...review };
  let list = [...drafts];
  const bridge = fakeBridge({
    'memory:status': () => status({ ...current, drafts: list.length }),
    'memory:list': () => ({ ok: true, items: [] }),
    'memory:set-review': ({ enabled }: { enabled: boolean }) => {
      current = { ...current, enabled };
      return { ok: true, enabled };
    },
    'memory:review-drafts': () => ({ ok: true, enabled: current.enabled, items: list }),
    'memory:review-approve': ({ id }: { id: string }) => {
      list = list.filter((d) => d.id !== id);
      return { ok: true, id: 7, message: 'Saved to memory.' };
    },
    'memory:review-dismiss': ({ id }: { id: string }) => {
      list = list.filter((d) => d.id !== id);
      return { ok: true };
    },
  });
  const user = userEvent.setup();
  render(<MemoryPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} />);
  return { ...bridge, user };
}

describe('look back after a task (plan D4)', () => {
  it('is off by default and the owner turns it on in Memory', async () => {
    const { user, invoke } = setup();
    const box = (await screen.findByLabelText('Suggest notes and skills after a long task')) as HTMLInputElement;
    expect(box.checked).toBe(false);
    for (const more of screen.getAllByRole('button', { name: 'Learn more' })) await user.click(more);
    expect(screen.getByText(/Nothing is saved until you approve it/)).toBeTruthy();
    expect(screen.queryByText('Suggestions waiting')).toBeNull();
    await user.click(box);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:set-review', { enabled: true }));
    expect(await screen.findByText('Suggestions are on.')).toBeTruthy();
  });

  it('a memory draft is saved only when approved', async () => {
    const { user, invoke } = setup({ enabled: true, drafts: 1 }, [memoryDraft]);
    expect(await screen.findByText('Wants sales totals in taka.')).toBeTruthy();
    expect(screen.getByText('From what you said: “totals in taka, not dollars”')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('memory:review-approve', expect.anything());
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:review-approve', { id: 'a1' }));
    await waitFor(() => expect(screen.queryByText('Wants sales totals in taka.')).toBeNull());
  });

  it('a memory draft can be edited first; Approve saves the edited text, the outside warning stays', async () => {
    const outsideDraft: ReviewDraft = { ...memoryDraft, outside: true };
    const { user, invoke } = setup({ enabled: true, drafts: 1 }, [outsideDraft]);
    await screen.findByText('Wants sales totals in taka.');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByLabelText('The note as it will be saved') as HTMLTextAreaElement;
    expect(box.value).toBe('Wants sales totals in taka.');
    expect(screen.getByText(/This task read a web page, mail or a file/)).toBeTruthy();
    await user.clear(box);
    await user.type(box, 'Wants sales totals in taka, rounded to the nearest hundred.');
    expect(invoke).not.toHaveBeenCalledWith('memory:review-approve', expect.anything());
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('memory:review-approve', { id: 'a1', text: 'Wants sales totals in taka, rounded to the nearest hundred.' }),
    );
    await waitFor(() => expect(screen.queryByLabelText('The note as it will be saved')).toBeNull());
  });

  it('an emptied edit is not approved; Cancel goes back to the draft as it was', async () => {
    const { user, invoke } = setup({ enabled: true, drafts: 1 }, [memoryDraft]);
    await screen.findByText('Wants sales totals in taka.');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.clear(screen.getByLabelText('The note as it will be saved'));
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Write something first.')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('memory:review-approve', expect.anything());
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('The note as it will be saved')).toBeNull();
    expect(screen.getByText('Wants sales totals in taka.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:review-approve', { id: 'a1' }));
  });

  it('a draft can be dismissed', async () => {
    const { user, invoke } = setup({ enabled: true, drafts: 1 }, [memoryDraft]);
    await screen.findByText('Wants sales totals in taka.');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:review-dismiss', { id: 'a1' }));
    expect(invoke).not.toHaveBeenCalledWith('memory:review-approve', expect.anything());
  });

  it('a skill draft opens in the Skills editor instead of being saved, with a caution when outside content was read', async () => {
    const opened = vi.fn();
    const onOpen = (e: Event) => opened((e as CustomEvent).detail);
    window.addEventListener(OPEN_PAGE_EVENT, onOpen);
    try {
      const { user, invoke } = setup({ enabled: true, drafts: 1 }, [skillDraft]);
      expect(await screen.findByText('weekly-sales')).toBeTruthy();
      expect(screen.getByText(/This task read a web page, mail or a file/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Open in Skills' }));
      expect(opened).toHaveBeenCalledWith('skills');
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('memory:review-dismiss', { id: 'b2' }));
      expect(invoke).not.toHaveBeenCalledWith('skills-save', expect.anything());
      expect(takeSkillDraft()).toMatchObject({ name: 'weekly-sales', content: skillDraft.steps, permissions: [] });
    } finally {
      window.removeEventListener(OPEN_PAGE_EVENT, onOpen);
    }
  });
});

describe('Skills page with a suggested skill', () => {
  it('opens it as a new skill; only the normal Save stores it', async () => {
    requestSkillDraft(formFromDraft(skillDraft as Extract<ReviewDraft, { kind: 'skill' }>));
    const bridge = fakeBridge({
      'skills-get-all': { success: true, skills: [] },
      'skills-save': (args: { name: string }) => ({ success: true, folderName: args.name }),
    });
    const user = userEvent.setup();
    render(<SkillsPage ipc={createIpcClient(bridge.bridge)} onClose={() => {}} />);
    expect(((await screen.findByLabelText('Name')) as HTMLInputElement).value).toBe('weekly-sales');
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe(skillDraft.description);
    expect(bridge.invoke).not.toHaveBeenCalledWith('skills-save', expect.anything());
    await user.click(screen.getByRole('button', { name: 'Save…' }));
    await waitFor(() =>
      expect(bridge.invoke).toHaveBeenCalledWith('skills-save', expect.objectContaining({ name: 'weekly-sales', content: skillDraft.steps, permissions: [] })),
    );
  });
});
