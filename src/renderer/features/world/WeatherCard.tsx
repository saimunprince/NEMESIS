import { useCallback, useEffect, useId, useState } from 'react';
import { language, t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { makePlace, pickPoints, savedPlace, savePlace, skyOf, thisZone, zonePlace, type Place, type WeatherPoint } from '../../services/weather/place';

type View = { kind: 'loading' } | { kind: 'ready'; series: WeatherPoint[]; fetchedAt: number | null; stale: boolean } | { kind: 'failed' };

const hourFmt = () => new Intl.DateTimeFormat(language() === 'bn' ? 'bn-BD' : undefined, { hour: 'numeric' });
const degrees = (n: number) => `${Math.round(n)}°`;

/**
 * Today's weather for one place, from the forecast the main process fetches (MET Norway). The
 * place is the user's own, or the main city of this PC's time zone until they set one, and that
 * approximation is said on the card. Only the place's rounded coordinates leave the PC.
 */
export function WeatherCard({ ipc }: { ipc: IpcClient }) {
  const ids = useId();
  const [place, setPlace] = useState<Place | null>(() => savedPlace() ?? zonePlace(thisZone()));
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', lat: '', lon: '' });
  const [bad, setBad] = useState(false);

  const load = useCallback(
    async (where: Place, live: () => boolean) => {
      setView({ kind: 'loading' });
      let res;
      try {
        res = await ipc.invoke('weather:get', { lat: where.lat, lon: where.lon });
      } catch {
        res = null;
      }
      if (!live()) return;
      if (res && res.ok === true && Array.isArray(res.series) && res.series.length) setView({ kind: 'ready', series: res.series, fetchedAt: res.fetchedAt ?? null, stale: Boolean(res.stale) });
      else setView({ kind: 'failed' });
    },
    [ipc],
  );

  useEffect(() => {
    if (!place) return undefined;
    let on = true;
    void load(place, () => on);
    return () => {
      on = false;
    };
  }, [place, load]);

  const startEdit = () => {
    setForm(place && !place.approximate ? { name: place.name, lat: String(place.lat), lon: String(place.lon) } : { name: '', lat: '', lon: '' });
    setBad(false);
    setEditing(true);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next = makePlace(form.name, form.lat, form.lon);
    if (!next) {
      setBad(true);
      return;
    }
    savePlace(next);
    setPlace(next);
    setEditing(false);
  };

  const useZone = () => {
    savePlace(null);
    setPlace(zonePlace(thisZone()));
    setEditing(false);
  };

  const shown = view.kind === 'ready' ? pickPoints(view.series, Date.now()) : null;
  const now = shown?.current ?? null;
  const sky = now ? skyOf(now.sym) : null;
  const fmt = hourFmt();

  return (
    <section className="nx-weather" aria-labelledby={`${ids}-t`}>
      <div className="nx-weather-head">
        <h3 id={`${ids}-t`} className="nx-micro">
          {t('weather.title')}
        </h3>
        {!editing && (
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={startEdit}>
            {place ? t('weather.change') : t('weather.set')}
          </button>
        )}
      </div>

      {editing ? (
        <form className="nx-weather-form" onSubmit={submit}>
          <label>
            <span>{t('weather.place')}</span>
            <input className="nx-input" value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            <span>{t('weather.lat')}</span>
            <input className="nx-input" inputMode="decimal" value={form.lat} placeholder="23.81" onChange={(e) => setForm({ ...form, lat: e.target.value })} />
          </label>
          <label>
            <span>{t('weather.lon')}</span>
            <input className="nx-input" inputMode="decimal" value={form.lon} placeholder="90.41" onChange={(e) => setForm({ ...form, lon: e.target.value })} />
          </label>
          <p className="nx-set-hint" data-bad={bad ? 'true' : undefined} role={bad ? 'alert' : undefined}>
            {bad ? t('weather.bad') : t('weather.formHint')}
          </p>
          <div className="nx-weather-actions">
            <button type="submit" className="nx-btn nx-btn-primary nx-btn-small">
              {t('weather.save')}
            </button>
            {zonePlace(thisZone()) && (
              <button type="button" className="nx-btn nx-btn-small" onClick={useZone}>
                {t('weather.useZone')}
              </button>
            )}
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => setEditing(false)}>
              {t('weather.cancel')}
            </button>
          </div>
        </form>
      ) : !place ? (
        <p className="nx-set-hint">{t('weather.noPlace')}</p>
      ) : (
        <>
          {view.kind === 'loading' && (
            <p className="nx-set-hint">
              <span className="nx-spinner" aria-hidden="true" /> {t('weather.loading')}
            </p>
          )}
          {view.kind === 'failed' && (
            <p className="nx-set-hint">
              {t('weather.failed')}{' '}
              <button type="button" className="nx-link-btn" onClick={() => void load(place, () => true)}>
                {t('weather.retry')}
              </button>
            </p>
          )}
          {now && (
            <>
              <div className="nx-weather-now">
                <strong>{degrees(now.temp)}</strong>
                <div>
                  <span>{sky ? t(`weather.sky.${sky}` as MessageKey) : t('weather.skyUnknown')}</span>
                  <small>
                    {place.name}
                    {place.approximate ? ` · ${t('weather.approx')}` : ''}
                  </small>
                </div>
              </div>
              <p className="nx-weather-detail">
                {now.wind !== null ? t('weather.wind', { n: now.wind.toFixed(1) }) : `${t('weather.windLabel')}: ${t('weather.na')}`}
                {' · '}
                {now.rh !== null ? t('weather.humidity', { n: Math.round(now.rh) }) : `${t('weather.humidityLabel')}: ${t('weather.na')}`}
              </p>
              {shown && shown.later.length > 0 && (
                <ul className="nx-weather-later">
                  {shown.later.map((p) => {
                    const s = skyOf(p.sym);
                    return (
                      <li key={p.t}>
                        <time dateTime={new Date(p.t).toISOString()}>{fmt.format(new Date(p.t))}</time>
                        <strong>{degrees(p.temp)}</strong>
                        <span>{s ? t(`weather.sky.${s}` as MessageKey) : '—'}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="nx-weather-credit">
                {t('weather.credit')}
                {view.kind === 'ready' && view.stale ? ` · ${t('weather.stale')}` : ''}
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}
