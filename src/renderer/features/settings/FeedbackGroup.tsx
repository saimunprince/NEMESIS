import { useState } from 'react';
import type { FormEvent } from 'react';
import { t } from '../../i18n';
import { Group, SaveStatus, useSaveState } from './ui';

export type FeedbackFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

const MAX = 6000;

/** Send stars and a few words to the makers (the app's own "/__api/submit-feedback" route, electron/services/api-bridge.js). */
export async function sendFeedback(rating: number, message: string, fetchImpl: FeedbackFetch): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl('/__api/submit-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rating, message: message.trim().slice(0, MAX), category: 'general', source: 'settings' }),
    });
    const body = (await res.json().catch(() => null)) as { success?: boolean; error?: string } | null;
    if (res.ok && body && body.success === true) return { ok: true };
    return { ok: false, error: typeof body?.error === 'string' && body.error ? body.error : '' };
  } catch {
    return { ok: false, error: '' };
  }
}

/** Stars and a message. Nothing is sent until Send is pressed, and only what is typed here goes. */
export function FeedbackGroup({ fetchImpl }: { fetchImpl?: FeedbackFetch }) {
  const [rating, setRating] = useState(0);
  const [message, setMessage] = useState('');
  const act = useSaveState();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!rating && !message.trim()) {
      act.failed(t('feedback.empty'));
      return;
    }
    act.saving();
    const result = await sendFeedback(rating, message, fetchImpl ?? ((url, init) => window.fetch(url, init)));
    if (result.ok) {
      setRating(0);
      setMessage('');
      act.saved(t('feedback.sent'));
    } else act.failed(result.error || t('feedback.failed'));
  };

  return (
    <Group title={t('feedback.title')} hint={t('feedback.hint')}>
      <form className="nx-feedback" onSubmit={(e) => void submit(e)} noValidate>
        <fieldset className="nx-stars">
          <legend className="nx-set-label">{t('feedback.rating')}</legend>
          <div className="nx-stars-row">
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className="nx-star" data-on={n <= rating ? 'true' : undefined}>
                <input type="radio" name="nx-feedback-rating" value={n} checked={rating === n} onChange={() => setRating(n)} onClick={() => rating === n && setRating(0)} aria-label={t(n === 1 ? 'feedback.star' : 'feedback.stars', { n })} />
                <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
                  <path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 17.1 6.6 20l1.1-6.1L3.2 9.6l6.1-.8z" />
                </svg>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="nx-set-label" htmlFor="nx-feedback-text">
          {t('feedback.message')}
        </label>
        <textarea id="nx-feedback-text" className="nx-input nx-feedback-text" rows={4} maxLength={MAX} value={message} onChange={(e) => { act.reset(); setMessage(e.target.value); }} placeholder={t('feedback.placeholder')} />
        <div className="nx-set-actions">
          <button type="submit" className="nx-btn nx-btn-primary" disabled={act.busy}>
            {t('feedback.send')}
          </button>
        </div>
      </form>
      <SaveStatus state={act.state} />
    </Group>
  );
}
