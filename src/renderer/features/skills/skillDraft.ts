/**
 * Plan D4: a skill the look back after a task suggested, handed from the Memory page to the Skills
 * editor. The editor opens it as a new skill; nothing is stored until the user presses Save, and
 * that Save asks in the app's own window like every other. The page takes the form once
 * (`takeSkillDraft`) and listens for later ones (`onSkillDraft`), as memoryFocus does.
 */
import { EMPTY_FORM, type SkillForm } from './logic';

export const SKILL_DRAFT_EVENT = 'jarvis-next:skill-draft';

let pending: SkillForm | null = null;

/** The suggested skill as an editor form. No permissions: the user ticks what it may do. */
export function formFromDraft(d: { name: string; description: string; whenToUse?: string; steps: string }): SkillForm {
  return { ...EMPTY_FORM, name: d.name, description: d.description, whenToUse: d.whenToUse ?? '', content: d.steps, version: '1.0.0', permissions: [] };
}

export function requestSkillDraft(form: SkillForm): void {
  pending = form;
  window.dispatchEvent(new CustomEvent(SKILL_DRAFT_EVENT, { detail: form }));
}

/** The form waiting for the Skills page, once (null when none). */
export function takeSkillDraft(): SkillForm | null {
  const form = pending;
  pending = null;
  return form;
}

/** Calls `open` with each form handed over while the page is open; returns the unsubscribe. */
export function onSkillDraft(open: (form: SkillForm) => void): () => void {
  const handler = (e: Event) => {
    const form = (e as CustomEvent).detail as SkillForm | undefined;
    if (form && typeof form.name === 'string') {
      pending = null;
      open(form);
    }
  };
  window.addEventListener(SKILL_DRAFT_EVENT, handler);
  return () => window.removeEventListener(SKILL_DRAFT_EVENT, handler);
}
