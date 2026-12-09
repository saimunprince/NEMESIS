import { useCallback, useEffect, useMemo, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { forgetHome, homeStatus, onHomeEvent, setHomeAllow, setHomeConnection, testHome, type HomeAllow, type HomeMode, type HomeStatus, type HomeTest } from '../../services/homeAssistant';
import { LoadError, Loading, SaveStatus, Section, useSaveState } from '../settings/ui';
import { homeError, hx, type HomeKey } from './strings';
import { urlKind } from './url';
import '../../styles/smarthome.css';

/** The kinds of device, in the order they are shown (main's DOMAINS; unknown ones are not shown). */
const DOMAIN_ORDER = ['light', 'switch', 'media_player', 'fan', 'climate', 'lock', 'alarm_control_panel', 'cover', 'scene', 'sensor', 'binary_sensor'] as const;
const MAX_SHOWN = 120;

/**
 * Settings → Smart home: the address of the user's Home Assistant and a long-lived access token
 * (kept in the encrypted key store by main; never sent back here), a Test that shows the version
 * and how many devices Jarvis may see, and the allowlist: per kind of device, optionally narrowed
 * to areas and to single devices. Everything shown is main's real state.
 */
export function HomeSection({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<HomeStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tested, setTested] = useState<HomeTest | null>(null);

  const load = useCallback(async () => {
    const res = await homeStatus(ipc);
    if (res.ok) {
      setState(res);
      setLoadError(null);
    } else setLoadError(homeError(res));
  }, [ipc]);

  useEffect(() => {
    void load();
    return onHomeEvent(ipc, (e) => {
      if (e.type === 'changed') void load();
    });
  }, [ipc, load]);

  return (
    <Section id="nx-set-smarthome" title={hx('shome.title')} intro={hx('shome.intro')}>
      {!state && !loadError && <Loading what={hx('shome.title')} />}
      {loadError && !state && <LoadError text={loadError} onRetry={() => void load()} />}
      {state && !state.secure && (
        <p className="nx-set-hint nx-sh-warn" role="note">
          {hx('shome.insecure')}
        </p>
      )}
      {state?.locked && <p className="nx-set-empty">{hx('shome.locked')}</p>}
      {state && !state.locked && (
        <>
          <ConnectionCard
            ipc={ipc}
            state={state}
            tested={tested}
            onStatus={(s) => {
              setState(s);
              if (!s.configured) setTested(null);
            }}
            onTested={setTested}
          />
          <AllowCard ipc={ipc} state={state} tested={tested} onStatus={setState} />
        </>
      )}
    </Section>
  );
}

function ConnectionCard({ ipc, state, tested, onStatus, onTested }: { ipc: IpcClient; state: HomeStatus; tested: HomeTest | null; onStatus: (s: HomeStatus) => void; onTested: (t: HomeTest | null) => void }) {
  const [url, setUrl] = useState(state.url);
  const [token, setToken] = useState('');
  const act = useSaveState();
  const ids = 'nx-sh';

  useEffect(() => {
    setUrl(state.url);
  }, [state.url]);

  const kind = urlKind(url);
  const edited = url.trim() !== state.url || Boolean(token.trim());

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    act.saving();
    const res = await setHomeConnection(ipc, url.trim(), token.trim() || undefined);
    if (res.ok) {
      setToken('');
      onStatus(res);
      onTested(null);
      act.saved(hx('shome.saved'));
    } else act.failed(homeError(res));
  };

  const test = async () => {
    act.saving();
    onTested(null);
    const res = await testHome(ipc);
    if (res.ok) {
      onTested(res);
      act.saved(res.version ? hx('shome.testOk', { version: res.version, total: res.total, visible: res.visible }) : hx('shome.testOkNoVersion', { total: res.total, visible: res.visible }));
    } else act.failed(homeError(res));
  };

  const forget = async () => {
    act.saving();
    const res = await forgetHome(ipc);
    if (res.ok) {
      setUrl('');
      setToken('');
      onStatus(res);
      act.saved(hx('shome.forgotten'));
    } else act.failed(homeError(res));
  };

  return (
    <div className="nx-set-group nx-sh-card">
      <h4 className="nx-micro nx-set-group-title">{hx('shome.connection')}</h4>
      <p className="nx-set-current nx-sh-status" data-tone={state.configured ? 'good' : 'off'} role="status" aria-live="polite">
        <span className="nx-micro">{hx('shome.status')}</span> <span className="nx-sh-dot" aria-hidden="true" /> {state.configured ? hx('shome.connectedTo', { url: state.url }) : hx('shome.notConnected')}
        {tested && <span className="nx-sh-version"> · Home Assistant {tested.version || '—'}</span>}
      </p>
      <form className="nx-set-form" onSubmit={(e) => void save(e)} noValidate>
        <label className="nx-set-label" htmlFor={`${ids}-url`}>
          {hx('shome.url')}
        </label>
        <input
          id={`${ids}-url`}
          className="nx-input"
          type="url"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          placeholder={hx('shome.urlPlaceholder')}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        {kind === 'plain' && (
          <p className="nx-set-hint nx-sh-warn" role="alert">
            {hx('shome.warnPlain')}
          </p>
        )}
        {kind === 'local' && <p className="nx-set-hint">{hx('shome.httpLocal')}</p>}
        <label className="nx-set-label" htmlFor={`${ids}-token`}>
          {hx('shome.token')}
        </label>
        <input
          id={`${ids}-token`}
          className="nx-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          placeholder={state.hasToken ? hx('shome.tokenSaved') : ''}
          onChange={(e) => setToken(e.target.value)}
        />
        <div className="nx-set-actions">
          <button type="submit" className="nx-btn" disabled={act.busy || !edited || kind === 'bad' || kind === 'empty' || !state.secure}>
            {hx('shome.save')}
          </button>
          <button type="button" className="nx-btn nx-btn-primary" onClick={() => void test()} disabled={act.busy || !state.configured || edited}>
            {hx('shome.test')}
          </button>
          {(state.configured || state.hasToken || state.url) && (
            <button type="button" className="nx-btn" onClick={() => void forget()} disabled={act.busy}>
              {hx('shome.forget')}
            </button>
          )}
        </div>
      </form>
      <SaveStatus state={act.state} />
      <details className="nx-sh-how" open={!state.configured}>
        <summary>{hx('shome.how')}</summary>
        <ol className="nx-sh-steps">
          <li>{hx('shome.step1')}</li>
          <li>{hx('shome.step2')}</li>
          <li>{hx('shome.step3')}</li>
        </ol>
      </details>
    </div>
  );
}

function AllowCard({ ipc, state, tested, onStatus }: { ipc: IpcClient; state: HomeStatus; tested: HomeTest | null; onStatus: (s: HomeStatus) => void }) {
  const act = useSaveState();
  const [filter, setFilter] = useState('');
  const allow = state.allow;

  const change = async (next: Partial<HomeAllow>) => {
    act.saving();
    const res = await setHomeAllow(ipc, next);
    if (res.ok) {
      onStatus(res);
      act.saved();
    } else act.failed(homeError(res));
  };

  const domains = DOMAIN_ORDER.filter((d) => state.domains[d]);
  const areaList = useMemo(() => [...new Set([...(tested?.areas ?? []), ...allow.areas])].sort((a, b) => a.localeCompare(b)), [tested, allow.areas]);
  const deviceList = useMemo(() => {
    const listed = (tested?.entities ?? []).filter((e) => allow.domains[e.domain] && allow.domains[e.domain] !== 'off');
    const known = new Set(listed.map((e) => e.id));
    const saved = allow.entities.filter((id) => !known.has(id)).map((id) => ({ id, name: id, domain: id.split('.')[0], area: '' }));
    const all = [...saved, ...listed];
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? all.filter((e) => words.every((w) => `${e.name} ${e.id} ${e.area}`.toLowerCase().includes(w))) : all;
  }, [tested, allow, filter]);

  const toggleIn = (list: string[], item: string, on: boolean) => (on ? [...new Set([...list, item])] : list.filter((x) => x !== item));

  return (
    <div className="nx-set-group nx-sh-card">
      <h4 className="nx-micro nx-set-group-title">{hx('shome.allowTitle')}</h4>
      <p className="nx-set-hint">{hx('shome.allowHint')}</p>
      <div className="nx-sh-domains">
        {domains.map((d) => {
          const spec = state.domains[d];
          const id = `nx-sh-d-${d}`;
          return (
            <div key={d} className="nx-sh-domain" data-risk={spec.risk}>
              <label className="nx-set-label" htmlFor={id}>
                {hx(`shome.d.${d}` as HomeKey)}
              </label>
              <select id={id} className="nx-input" value={allow.domains[d] ?? 'off'} disabled={act.busy} onChange={(e) => void change({ domains: { [d]: e.target.value as HomeMode } })}>
                {spec.modes.map((m) => (
                  <option key={m} value={m}>
                    {hx(`shome.mode.${m}` as HomeKey)}
                  </option>
                ))}
              </select>
              {spec.risk === 'approve' && allow.domains[d] === 'approve' && <p className="nx-set-hint nx-sh-approve">{hx('shome.approveNote')}</p>}
            </div>
          );
        })}
      </div>

      <fieldset className="nx-sh-pick">
        <legend className="nx-set-label">{hx('shome.areas')}</legend>
        {tested && tested.areas === null && (
          <p className="nx-set-hint nx-sh-warn" role="note">
            {hx('shome.areasUnavailable')}
          </p>
        )}
        {!tested && !areaList.length && <p className="nx-set-hint">{hx('shome.areasTestFirst')}</p>}
        {areaList.length > 0 && (
          <div className="nx-sh-checks">
            {areaList.map((a) => (
              <label key={a} className="nx-sh-check">
                <input type="checkbox" checked={allow.areas.includes(a)} disabled={act.busy} onChange={(e) => void change({ areas: toggleIn(allow.areas, a, e.target.checked) })} />
                <span>{a}</span>
              </label>
            ))}
          </div>
        )}
        <p className="nx-set-hint">{hx('shome.areasHint')}</p>
      </fieldset>

      <fieldset className="nx-sh-pick">
        <legend className="nx-set-label">{hx('shome.devices')}</legend>
        {!tested && !allow.entities.length ? (
          <p className="nx-set-hint">{hx('shome.devicesTestFirst')}</p>
        ) : (
          <>
            <input className="nx-input nx-sh-filter" type="search" aria-label={hx('shome.devicesFilter')} placeholder={hx('shome.devicesFilter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
            <div className="nx-sh-checks nx-sh-devices">
              {deviceList.slice(0, MAX_SHOWN).map((e) => (
                <label key={e.id} className="nx-sh-check">
                  <input type="checkbox" checked={allow.entities.includes(e.id)} disabled={act.busy} onChange={(ev) => void change({ entities: toggleIn(allow.entities, e.id, ev.target.checked) })} />
                  <span>
                    {e.name}
                    <span className="nx-sh-id"> {e.id}{e.area ? ` · ${e.area}` : ''}</span>
                  </span>
                </label>
              ))}
            </div>
            {deviceList.length + (tested?.more ?? 0) > MAX_SHOWN && <p className="nx-set-hint">{hx('shome.devicesMore', { count: deviceList.length + (tested?.more ?? 0) - MAX_SHOWN })}</p>}
          </>
        )}
        <p className="nx-set-hint">{hx('shome.devicesHint')}</p>
      </fieldset>
      <SaveStatus state={act.state} />
    </div>
  );
}
