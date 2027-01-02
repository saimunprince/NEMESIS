import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { LiveEstimate } from '../../types/ipc';
import { Dialog } from '../../components/Dialog';
import { Group, Toggle } from './ui';
import { live, liveCode } from './liveStrings';

const CONSENT_VERSION = 1; // electron/services/voice-beta/live.js LIVE_CONSENT_VERSION

const money = (n: number) => n.toFixed(2);

/**
 * Freefall audit F16: Live mode (Settings → Interface). Off by default and hidden until main has answered, and
 * not offered at all without a cost estimate. Turning it on the first time shows the consent screen (what is
 * sent, to whom, the cost, how it stops); only "Agree" saves `liveConsent` with `liveMode`. While a conversation
 * runs, Start / Stop Live go to main (voice-beta:live); main and the engine check everything again. The line
 * "Live is on" follows main's `voice-beta:live-state`; the sign on every screen is the screen HUD (main).
 */
export function LiveGroup({ ipc }: { ipc: IpcClient }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [consent, setConsent] = useState(0);
  const [estimate, setEstimate] = useState<LiveEstimate | null>(null);
  const [asking, setAsking] = useState(false);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    let alive = true;
    void ipc.invoke('voice-beta:get-config').then((r) => {
      if (!alive || !r || r.ok !== true) return;
      setOn(r.liveMode === true);
      setConsent(typeof r.liveConsent === 'number' ? r.liveConsent : 0);
      setEstimate(r.liveEstimate ?? null);
      setRunning(r.liveRunning === true);
    });
    const off = ipc.on('voice-beta:live-state', (state) => {
      if (!alive || !state) return;
      setRunning(state.on === true);
      if (state.on !== true) setNote('');
    });
    return () => {
      alive = false;
      off();
    };
  }, [ipc]);

  if (on === null || !estimate) return null;
  const fill = { low: money(estimate.low), high: money(estimate.high), gap: estimate.frameGapSecs };

  const save = async (patch: { liveMode: boolean; liveConsent?: number }) => {
    setBusy(true);
    setNote('');
    const r = await ipc.invoke('voice-beta:save-config', patch);
    setBusy(false);
    if (r && r.ok === true) {
      setOn(r.liveMode === true);
      if (typeof r.liveConsent === 'number') setConsent(r.liveConsent);
      setNote(r.liveMode === true ? live('saved') : live('savedOff'));
    } else {
      setNote(live('failed'));
    }
  };

  const switchTo = (next: boolean) => {
    if (next && consent !== CONSENT_VERSION) {
      setAsking(true);
      return;
    }
    if (!next && running) void ipc.invoke('voice-beta:live', { on: false });
    void save({ liveMode: next });
  };

  const startStop = async () => {
    setBusy(true);
    setNote('');
    const r = await ipc.invoke('voice-beta:live', { on: !running });
    setBusy(false);
    if (!r || r.ok !== true) setNote(liveCode(r?.code));
    else setRunning(r.on === true);
  };

  return (
    <Group title={live('title')} hint={note || undefined}>
      <Toggle label={live('label')} checked={on} disabled={busy} onChange={switchTo} hint={live('hint', fill)} />
      <p className="nx-set-hint">{live('cost', fill)}{estimate.asOf ? '' : ` ${live('costUnchecked')}`}</p>
      {on && (
        <div>
          <button type="button" className={running ? 'nx-btn nx-btn-small nx-btn-danger' : 'nx-btn nx-btn-small nx-btn-primary'} disabled={busy} onClick={() => void startStop()}>
            {running ? live('stop') : live('start')}
          </button>
          <p role="status" className="nx-set-hint">{running ? live('on') : live('off')}</p>
        </div>
      )}
      {asking && (
        <Dialog titleId="live-consent-title" title={live('consentTitle')} onClose={() => setAsking(false)}>
          <p>{live('consentWhat', fill)}</p>
          <p>{live('consentWho')}</p>
          <p>{live('consentCost', fill)}</p>
          <p>{live('consentRules')}</p>
          <p>{live('consentStop')}</p>
          <div className="nx-dlg-foot">
            <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setAsking(false)}>
              {live('cancel')}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn-primary"
              onClick={() => {
                setAsking(false);
                void save({ liveMode: true, liveConsent: CONSENT_VERSION });
              }}
            >
              {live('agree')}
            </button>
          </div>
        </Dialog>
      )}
    </Group>
  );
}
