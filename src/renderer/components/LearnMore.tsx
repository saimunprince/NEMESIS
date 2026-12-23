import { useState } from 'react';
import { t } from '../i18n';

/** Help text longer than this (about two lines in a side column) is folded. */
export const FOLD_AT = 160;

/**
 * The first sentence of a long help text, and the rest. Short texts, and texts with no sentence end
 * early enough, are not split (`rest` is empty). Works for English (". ") and Bangla ("। ").
 */
export function splitHelp(text: string, limit = FOLD_AT): { first: string; rest: string } {
  const clean = text.trim();
  if (clean.length <= limit) return { first: clean, rest: '' };
  const end = /[.!?।](?=\s)/u.exec(clean);
  if (!end || end.index + 1 >= clean.length - 20) return { first: clean, rest: '' };
  return { first: clean.slice(0, end.index + 1), rest: clean.slice(end.index + 1).trim() };
}

/**
 * A help paragraph whose first sentence stays visible; the rest opens with a small "Learn more".
 * Short help is shown whole, with no button.
 */
export function LearnMore({ text, className = 'nx-set-hint', id, limit }: { text: string; className?: string; id?: string; limit?: number }) {
  const [open, setOpen] = useState(false);
  const { first, rest } = splitHelp(text, limit);
  if (!rest)
    return (
      <p id={id} className={className}>
        {text}
      </p>
    );
  return (
    <p id={id} className={`${className} nx-learnmore`} data-open={open ? 'true' : undefined}>
      {open ? `${first} ${rest}` : first}{' '}
      <button type="button" className="nx-learnmore-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? t('common.showLess') : t('common.learnMore')}
      </button>
    </p>
  );
}
