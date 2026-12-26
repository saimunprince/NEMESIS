import { describe, expect, it } from 'vitest';
import { t } from '../i18n';
import { describeStartFailure } from './errors';

// Production readiness 5A (26 Dec 2026): in Cloud mode main answers a failed start with its own codes
// (voice-beta-manager.js _openCloudSession). They used to fall through to "The voice engine could not start"
// with the raw code as the detail, which told the user nothing they could act on.
describe('describeStartFailure: Cloud mode', () => {
  it('each Cloud code says what is wrong, not that the engine failed', () => {
    const codes = ['cloud_signin', 'cloud_no_plan', 'cloud_not_live', 'cloud_limit', 'cloud_unavailable'];
    const titles = codes.map((code) => describeStartFailure({ ok: false, code }).title);
    for (const title of titles) expect(title).not.toBe(t('error.engineFailed'));
    expect(new Set(titles).size).toBe(codes.length);
  });

  it('the daily limit says when it resets when main knows', () => {
    const at = '2026-12-27T00:00:00Z';
    const p = describeStartFailure({ ok: false, code: 'cloud_limit', message: `resets_at=${at}` });
    expect(p.title).toBe(t('error.cloudLimit'));
    expect(p.detail).toContain(new Date(at).toLocaleString());
    expect(describeStartFailure({ ok: false, code: 'cloud_limit' }).detail).toBeUndefined();
    expect(describeStartFailure({ ok: false, code: 'cloud_limit', message: 'resets_at=nonsense' }).detail).toBeUndefined();
  });

  it('an unknown code still falls back to the engine line with the code as detail', () => {
    expect(describeStartFailure({ ok: false, code: 'something_new' })).toEqual({ title: t('error.engineFailed'), detail: 'something_new' });
  });
});
