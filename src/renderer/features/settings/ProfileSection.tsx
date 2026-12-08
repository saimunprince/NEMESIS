import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { errorText } from './logic';
import { announceProfileChange } from '../profile/logic';
import { Group, LoadError, Loading, SaveStatus, Section, useSaveState } from './ui';

const FIELDS = ['name', 'location', 'profession'] as const;
type Field = (typeof FIELDS)[number];
type Form = Record<Field, string>;

const MAX = 80;
const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX) : '');

/** The three profile fields out of whatever the profile file holds. */
export function profileForm(raw: unknown): Form {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return { name: clean(o.name), location: clean(o.location), profession: clean(o.profession) };
}

/** What Jarvis knows you as: name, place, work (the same profile file the first-run setup writes). */
export function ProfileSection({ ipc }: { ipc: IpcClient }) {
  const [base, setBase] = useState<Record<string, unknown> | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const save = useSaveState();

  const load = useCallback(async () => {
    setLoadError(null);
    const result = await ipc.invoke('load-user-profile');
    // No profile file yet is an empty profile, not a failure.
    const empty = Boolean(result && typeof result === 'object' && (result as { code?: string }).code === 'empty');
    if (!empty && result && typeof result === 'object' && (result as { ok?: boolean }).ok === false) {
      setLoadError(errorText(result));
      return;
    }
    const profile = !empty && result && typeof result === 'object' ? result : {};
    setBase(profile);
    setForm(profileForm(profile));
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = Boolean(form && base && FIELDS.some((f) => clean(form[f]) !== profileForm(base)[f]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form || !base) return;
    save.saving();
    const next = { ...base, name: clean(form.name), location: clean(form.location), profession: clean(form.profession) };
    const result = await ipc.invoke('save-user-profile', next);
    if (result && result.ok !== false && result.success !== false) {
      setBase(next);
      setForm(profileForm(next));
      save.saved(t('profile.saved'));
      // The avatar in the top bar reads the name again.
      announceProfileChange();
    } else save.failed(errorText(result));
  };

  return (
    <Section id="nx-set-profile" title={t('profile.title')} intro={t('profile.intro')}>
      {!form && !loadError && <Loading what={t('profile.what')} />}
      {loadError && !form && <LoadError text={loadError} onRetry={() => void load()} />}
      {form && (
        <Group>
          <form className="nx-set-form" onSubmit={(e) => void submit(e)} noValidate>
            {FIELDS.map((f) => (
              <div key={f} className="nx-set-field">
                <label className="nx-set-label" htmlFor={`nx-profile-${f}`}>
                  {t(`profile.${f}`)}
                </label>
                <input
                  id={`nx-profile-${f}`}
                  className="nx-input"
                  type="text"
                  maxLength={MAX}
                  autoComplete="off"
                  value={form[f]}
                  onChange={(e) => {
                    save.reset();
                    setForm({ ...form, [f]: e.target.value });
                  }}
                />
              </div>
            ))}
            <div className="nx-set-actions">
              <button type="submit" className="nx-btn nx-btn-primary" disabled={!dirty || save.busy}>
                {t('common.save')}
              </button>
            </div>
          </form>
          <SaveStatus state={save.state} />
        </Group>
      )}
    </Section>
  );
}
