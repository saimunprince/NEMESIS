import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { GestureState } from '../../types/ipc';
import { Group, LoadError, Loading, SaveStatus, Section, Segmented, Toggle, useSaveState, type Choice } from './ui';
import { GestureGuide } from '../visual/GestureGuide';

export const isGestureState = (v: unknown): v is GestureState =>
  Boolean(v && typeof v === 'object' && typeof (v as GestureState).phase === 'string' && typeof (v as GestureState).prefs === 'object' && (v as GestureState).prefs !== null);

const REACH: readonly Choice<'small' | 'medium' | 'large'>[] = [
  { value: 'small', get label() { return t('gesture.small'); }, get hint() { return t('gesture.smallHint'); } },
  { value: 'medium', get label() { return t('gesture.medium'); }, get hint() { return t('gesture.mediumHint'); } },
  { value: 'large', get label() { return t('gesture.large'); }, get hint() { return t('gesture.largeHint'); } },
];

/** Gesture control: move the pointer with a hand in front of the camera (electron/services/gesture-control.js). */
export function GestureSection({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<GestureState | null>(null);
  const [failed, setFailed] = useState(false);
  const act = useSaveState();

  const load = useCallback(async () => {
    setFailed(false);
    const result = await ipc.invoke('gesture:get-state');
    if (isGestureState(result)) setState(result);
    else setFailed(true);
  }, [ipc]);

  useEffect(() => {
    void load();
    return ipc.on('gesture:state', (next) => {
      if (isGestureState(next)) setState(next);
    });
  }, [ipc, load]);

  const run = async (channel: 'gesture:start' | 'gesture:stop') => {
    act.saving();
    const result = await ipc.invoke(channel);
    if (isGestureState(result)) {
      setState(result);
      act.reset();
    } else act.failed(t('gesture.failed'));
  };

  const prefs = async (patch: Partial<GestureState['prefs']>) => {
    act.saving();
    const result = await ipc.invoke('gesture:set-prefs', patch);
    if (isGestureState(result)) {
      setState(result);
      act.saved(t('settings.savedNow'));
    } else act.failed(t('gesture.failed'));
  };

  const on = state ? state.phase !== 'off' : false;

  return (
    <Section id="nx-set-gesture" title={t('gesture.title')} intro={t('gesture.intro')}>
      {!state && !failed && <Loading what={t('gesture.what')} />}
      {failed && !state && <LoadError text={t('gesture.unread')} onRetry={() => void load()} />}
      {state && (
        <>
          <Group title={t('gesture.control')} hint={t('gesture.safety')}>
            <p className="nx-gesture-state" data-phase={state.phase} role="status">
              <span className="nx-gesture-dot" aria-hidden="true" />
              {state.phase === 'off' ? t('gesture.off') : state.phase === 'starting' ? t('gesture.starting') : t('gesture.on')}
              {on && state.delegate && <span className="nx-micro"> · {state.delegate}</span>}
            </p>
            {state.error && (
              <p className="nx-set-hint" data-kind="error" role="alert">
                {state.error}
              </p>
            )}
            <div className="nx-row-buttons">
              {on ? (
                <button type="button" className="nx-btn" onClick={() => void run('gesture:stop')} disabled={act.busy}>
                  {t('gesture.stop')}
                </button>
              ) : (
                <button type="button" className="nx-btn nx-btn-primary" onClick={() => void run('gesture:start')} disabled={act.busy}>
                  {t('gesture.start')}
                </button>
              )}
            </div>
          </Group>
          <Group title={t('gesture.feel')}>
            <Segmented label={t('gesture.reach')} value={state.prefs.reach} choices={REACH} onChange={(v) => void prefs({ reach: v })} disabled={act.busy} />
            <hr className="nx-set-divider" />
            <Toggle label={t('gesture.natural')} checked={state.prefs.naturalScroll} onChange={(v) => void prefs({ naturalScroll: v })} disabled={act.busy} hint={t('gesture.naturalHint')} />
            <SaveStatus state={act.state} />
          </Group>
          {/* How to use it: the six hand shapes and the command wheel. */}
          <GestureGuide />
        </>
      )}
    </Section>
  );
}
