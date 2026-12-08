import { t, type MessageKey } from '../../i18n';

/** The question put in the chat box for a headline or a pick. The user reads it, edits it, sends it. */
export function askLine(title: string): string {
  // The key is added to the tables by their keeper; until then the English line is used.
  const lead = t('world.askLead' as MessageKey);
  return `${lead === 'world.askLead' ? 'Tell me more about:' : lead} ${String(title ?? '').replace(/\s+/g, ' ').trim()}`;
}

/** The home screen's text box (features/chat/Composer). */
export const COMPOSER_ID = 'nx-input';

/**
 * Put text in the chat box and place the cursor after it; nothing is sent. The box is a React
 * field, so the value goes in through the element's own setter and an input event, which is what
 * typing does. False when the box is not on the page.
 */
export function fillComposer(text: string, doc: Document = document): boolean {
  const box = doc.getElementById(COMPOSER_ID);
  if (!(box instanceof HTMLTextAreaElement) && !(box instanceof HTMLInputElement)) return false;
  const proto = box instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (!setter) return false;
  setter.call(box, text);
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.focus();
  try {
    box.setSelectionRange(text.length, text.length);
  } catch {
    /* not a text field */
  }
  return true;
}
