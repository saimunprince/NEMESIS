import { brief, fail, ok, type ToolSpec } from './types';

/**
 * `save_skill` (plan F5): the brain saves one of the user's skills through the same path as the
 * Skills card — main's `skills-save` checks it (electron/services/skills/library.js) and asks the
 * user in its own dialog; the brain cannot answer that dialog. A skill saved here declares no
 * permissions; an existing skill keeps the ones it has. The app always tells the engine to save
 * skills this way (voice-beta/config.js saveViaApp), so the brain cannot write SKILL.md itself.
 */
export const saveSkill: ToolSpec = {
  name: 'save_skill',
  description:
    'Save one of the user\'s skills (a playbook for how they want a job done), only when they ask to keep a way of working as a skill. ' +
    'Give a short lowercase-hyphen name, a description saying what it does and when to use it, and the steps. ' +
    'To change a skill they name, call it with the same name and the whole new steps. The user confirms the save in a dialog.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Skill name: lowercase letters, numbers and hyphens, like weekly-report.', maxLength: 64 },
      description: { type: 'string', description: 'What it does and when to use it, in the words the user would say.', maxLength: 1024 },
      steps: { type: 'string', description: 'The instructions to follow, in Markdown.', maxLength: 60000 },
    },
    required: ['name', 'description', 'steps'],
  },
  // The user reads the skill in the dialog before pressing Save.
  timeoutMs: 85_000,
  async run(args, { ipc }) {
    const name = String(args.name ?? '').trim();
    const description = String(args.description ?? '').trim();
    const content = String(args.steps ?? '');
    if (!name || !description || !content.trim()) return fail('Give a "name", a "description" and the "steps".');
    // An existing skill of that name is changed (keeping its "when to use"); otherwise a new one is made.
    const slug = name.toLowerCase();
    const listed = await ipc.invoke('skills-get-all');
    const existing = 'skills' in listed ? listed.skills.find((s) => s.name.toLowerCase() === slug) : undefined;
    const res = await ipc.invoke('skills-save', {
      name,
      description,
      whenToUse: existing?.whenToUse ?? '',
      content,
      ...(existing ? { originalName: existing.name } : null),
    });
    if ('success' in res && res.success) {
      const saved = res.folderName || name;
      return ok(`Skill "${saved}" saved. It is used from the next conversation.`, `Skill saved: ${brief(saved, 60)}`);
    }
    const error = 'error' in res ? res.error : 'not saved';
    if ('cancelled' in res && res.cancelled) return fail('The user chose not to save the skill. Do not try again unless they ask.', 'Skill not saved');
    return fail(`The skill was not saved: ${error}`, 'Skill not saved');
  },
};
