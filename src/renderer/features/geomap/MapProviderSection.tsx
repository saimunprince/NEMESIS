import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { forgetGeo, geoStatus, onGeoEvent, setGeoProvider, testGeo, type GeoFail, type GeoStatus } from '../../services/geo';
import { t, type MessageKey } from '../../i18n';
import { LoadError, Loading, SaveStatus, Section, useSaveState } from '../settings/ui';

const failText = (res: GeoFail): string => {
  if (res.code === 'not_configured' && res.reason) return t(`geo.reason.${res.reason}` as MessageKey);
  const key = `geo.err.${res.code}` as MessageKey;
  const s = t(key);
  if (s !== key) return s;
  return res.message || t('geo.err.failed');
};

/**
 * Settings → Map provider: choose the provider and enter its key. The key goes to the main
 * process (encrypted key store) and never comes back to this page; only "a key is saved" does.
 */
export function MapProviderSection({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<GeoStatus | null>(null);
  const [loadError, setLoadError] = useState('');
  const [provider, setProvider] = useState('');
  const [key, setKey] = useState('');
  const act = useSaveState();

  const load = useCallback(async () => {
    const res = await geoStatus(ipc);
    if (res.ok) {
      setState(res);
      setProvider(res.provider);
      setLoadError('');
    } else setLoadError(failText(res));
  }, [ipc]);
  useEffect(() => {
    void load();
    return onGeoEvent(ipc, (e) => { if (e.type === 'changed') void load(); });
  }, [ipc, load]);

  const chosen = state?.providers.find((p) => p.id === provider) || null;
  const edited = Boolean(state) && (provider !== state?.provider || Boolean(key.trim()));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    act.saving();
    const res = await setGeoProvider(ipc, provider || 'none', key.trim() || undefined);
    if (res.ok) {
      setKey('');
      setState(res);
      setProvider(res.provider);
      act.saved(t('geo.set.saved'));
    } else act.failed(failText(res));
  };
  const test = async () => {
    act.saving();
    const res = await testGeo(ipc);
    if (res.ok) act.saved(t('geo.set.testOk'));
    else act.failed(failText(res));
  };
  const forget = async () => {
    act.saving();
    const res = await forgetGeo(ipc);
    if (res.ok) {
      setKey('');
      setState(res);
      setProvider('');
      act.saved(t('geo.set.forgotten'));
    } else act.failed(failText(res));
  };

  const statusLine = !state ? '' : state.configured
    ? t('geo.set.ready', { provider: state.providers.find((p) => p.id === state.provider)?.name || state.provider })
    : t(`geo.reason.${state.reason || 'no_provider'}` as MessageKey);

  return (
    <Section id="nx-set-geomap" title={t('geo.set.title')} intro={t('geo.set.intro')}>
      {!state && !loadError && <Loading what={t('geo.set.title')} />}
      {loadError && !state && <LoadError text={loadError} onRetry={() => void load()} />}
      {state && !state.secure && <p className="nx-set-hint" role="note">{t('geo.set.insecure')}</p>}
      {state?.locked && <p className="nx-set-empty">{t('geo.locked')}</p>}
      {state && state.localOnly && <p className="nx-set-hint" role="note">{t('geo.set.localOnly')}</p>}
      {state && !state.locked && (
        <div className="nx-set-group">
          <p className="nx-set-current" data-tone={state.configured ? 'good' : 'off'} role="status" aria-live="polite">
            <span className="nx-micro">{t('geo.set.status')}</span> {statusLine}
          </p>
          <form className="nx-set-form" onSubmit={(e) => void save(e)} noValidate>
            <label className="nx-set-label" htmlFor="nx-geo-provider">{t('geo.set.provider')}</label>
            <select id="nx-geo-provider" className="nx-input" value={provider} onChange={(e) => setProvider(e.target.value)}>
              <option value="">{t('geo.set.none')}</option>
              {state.providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {chosen?.needsKey && (
              <>
                <label className="nx-set-label" htmlFor="nx-geo-key">{t('geo.set.key')}</label>
                <input
                  id="nx-geo-key"
                  className="nx-input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={200}
                  value={key}
                  placeholder={state.hasKey && state.provider === provider ? t('geo.set.keySaved') : t('geo.set.keyPlaceholder')}
                  onChange={(e) => setKey(e.target.value)}
                />
                <p className="nx-set-hint">
                  {t('geo.set.keyHint')} {chosen.termsUrl && <span>{t('geo.set.terms')}: {chosen.termsUrl}</span>}
                </p>
              </>
            )}
            <div className="nx-set-actions">
              <button type="submit" className="nx-btn" disabled={act.busy || !edited || (Boolean(key.trim()) && !state.secure)}>{t('geo.set.save')}</button>
              <button type="button" className="nx-btn nx-btn-primary" onClick={() => void test()} disabled={act.busy || !state.configured || edited}>{t('geo.set.test')}</button>
              {(state.provider || state.hasKey) && <button type="button" className="nx-btn" onClick={() => void forget()} disabled={act.busy}>{t('geo.set.forget')}</button>}
            </div>
          </form>
          <SaveStatus state={act.state} />
        </div>
      )}
    </Section>
  );
}
