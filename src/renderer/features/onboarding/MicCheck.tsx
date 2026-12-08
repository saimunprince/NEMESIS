import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import { HEARD_LEVEL, micLevel } from './logic';
import { openMic } from '../../services/audioDevices';

type MicState = { kind: 'idle' } | { kind: 'starting' } | { kind: 'on'; heard: boolean } | { kind: 'error'; text: string };

function micError(err: unknown): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return `${t('error.micDenied')} ${t('error.micDeniedDetail')}`;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return t('error.micMissing');
  if (name === 'NotReadableError' || name === 'AbortError') return t('error.micBusy');
  return t('error.mic');
}

/**
 * A short microphone check: listen, draw the level, say when a voice came through. Nothing is
 * recorded or sent anywhere; the microphone is released when the check stops or the step closes.
 */
export function MicCheck({ deviceId }: { deviceId?: string } = {}) {
  const [state, setState] = useState<MicState>({ kind: 'idle' });
  const [level, setLevel] = useState(0);
  const stop = useRef<() => void>(() => {});

  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
      stop.current();
    },
    [],
  );

  const start = async () => {
    stop.current();
    setState({ kind: 'starting' });
    let stream: MediaStream | null = null;
    try {
      stream = await openMic(deviceId);
    } catch (err) {
      setState({ kind: 'error', text: micError(err) });
      return;
    }
    // Closed while the microphone was still opening: let it go at once.
    if (!alive.current) {
      stream.getTracks().forEach((tr) => tr.stop());
      return;
    }
    let ctx: AudioContext;
    let analyser: AnalyserNode;
    try {
      ctx = new AudioContext();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
    } catch (err) {
      stream.getTracks().forEach((tr) => tr.stop());
      setState({ kind: 'error', text: micError(err) });
      return;
    }
    const buf = new Uint8Array(analyser.fftSize);
    let frame = 0;
    let heard = false;
    const loop = () => {
      analyser.getByteTimeDomainData(buf);
      const v = micLevel(buf);
      setLevel(v);
      if (!heard && v >= HEARD_LEVEL) {
        heard = true;
        setState({ kind: 'on', heard: true });
      }
      frame = requestAnimationFrame(loop);
    };
    setState({ kind: 'on', heard: false });
    loop();
    const auto = setTimeout(() => stop.current(), 20_000);
    stop.current = () => {
      cancelAnimationFrame(frame);
      clearTimeout(auto);
      stream?.getTracks().forEach((tr) => tr.stop());
      void ctx.close().catch(() => {});
      stop.current = () => {};
      setLevel(0);
      setState((s) => (s.kind === 'on' ? { kind: 'idle' } : s));
    };
  };

  const on = state.kind === 'on';
  return (
    <div className="nx-mic-check">
      <div className="nx-mic-meter" role="meter" aria-label={t('onb.micLevel')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
        <span style={{ transform: `scaleX(${level})` }} />
      </div>
      <div className="nx-row-buttons">
        {on ? (
          <button type="button" className="nx-btn" onClick={() => stop.current()}>
            <Icon name="stop" size={14} />
            {t('onb.micStop')}
          </button>
        ) : (
          <button type="button" className="nx-btn nx-btn-primary" onClick={() => void start()} disabled={state.kind === 'starting'}>
            <Icon name="mic" size={14} />
            {t('onb.micStart')}
          </button>
        )}
      </div>
      <p className="nx-set-status" role="status" data-kind={state.kind === 'error' ? 'error' : state.kind === 'on' && state.heard ? 'saved' : undefined}>
        {state.kind === 'starting' && t('onb.micStarting')}
        {state.kind === 'on' && (state.heard ? t('onb.micHeard') : t('onb.micSay'))}
        {state.kind === 'error' && state.text}
      </p>
    </div>
  );
}
