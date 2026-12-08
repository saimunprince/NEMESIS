import { t, type MessageKey } from '../../i18n';
import type { CustomProblem } from '../../services/persona';

/**
 * The Character page's strings. The `char.*` keys are added to the string tables by their keeper;
 * this is the one place that casts them, so nothing else changes when they are in.
 */
export function tc(key: string, vars?: Record<string, string | number>): string {
  return t(key as MessageKey, vars);
}

/** Why an own character could not be saved, in words. */
export function problemText(problem: CustomProblem | 'touchName'): string {
  if (problem === 'name' || problem === 'touchName') return tc('char.errName');
  if (problem === 'prompt') return tc('char.errPrompt');
  if (problem === 'duplicate') return tc('char.errDuplicate');
  if (problem === 'full') return tc('char.errFull');
  return t('character.keepError');
}
