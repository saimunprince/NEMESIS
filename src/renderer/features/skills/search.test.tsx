import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { SkillSummary } from '../../types/ipc';
import { SkillsPage, searchSkills } from './SkillsPage';

const skills: SkillSummary[] = [
  { name: 'weekly-report', description: 'Writes my weekly report', enabled: true, usable: true, problems: [] },
  { name: 'inbox-tidy', description: 'Sorts mail every morning', enabled: false, usable: true, problems: [] },
];

describe('skills search', () => {
  it('matches the name or the description, every word, case ignored', () => {
    expect(searchSkills(skills, 'REPORT').map((s) => s.name)).toEqual(['weekly-report']);
    expect(searchSkills(skills, 'mail morning').map((s) => s.name)).toEqual(['inbox-tidy']);
    expect(searchSkills(skills, 'mail report')).toEqual([]);
    expect(searchSkills(skills, '  ')).toHaveLength(2);
  });

  it('narrows the list as you type and says when nothing matches', async () => {
    const { bridge } = fakeBridge({ 'skills-get-all': { success: true, skills } });
    const user = userEvent.setup();
    render(<SkillsPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    const box = await screen.findByLabelText('Search skills');
    await user.type(box, 'mail');
    expect(screen.queryByText('weekly-report')).toBeNull();
    expect(screen.getByText('inbox-tidy')).toBeTruthy();
    await user.type(box, 'zzz');
    expect(screen.getByText('No skill matches.')).toBeTruthy();
    await user.clear(box);
    expect(screen.getByText('weekly-report')).toBeTruthy();
  });

  it('has no search box while there are no skills', async () => {
    const { bridge } = fakeBridge({ 'skills-get-all': { success: true, skills: [] } });
    render(<SkillsPage ipc={createIpcClient(bridge)} onClose={() => {}} />);
    await screen.findByText(/No skills yet/);
    expect(screen.queryByLabelText('Search skills')).toBeNull();
  });
});
