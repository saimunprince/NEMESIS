import { useEffect, useState } from 'react';
import type { VoiceDiagnostics as Snapshot } from '../../services/voiceSession';
import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import { ago, ears, mouth } from './voiceVerdicts';

/** How often the panel reads the counters while it is open. */
export const POLL_MS = 250;

function Row({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className="nx-diag-row">
      <dt>{label}</dt>
      <dd data-bad={bad ? 'true' : undefined}>{value}</dd>
    </div>
  );
}

function Meter({ level, label }: { level: number; label: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, level)) * 100);
  return (
    <div className="nx-diag-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

/**
 * The live "why can't it hear me / why can't I hear it" panel (Ctrl + Shift + D). It polls the voice
 * session's counters (services/voiceSession.ts `diagnostics()`) and states two verdicts outright.
 * Idea from adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), src/ui/Diagnostics.tsx.
 */
export function VoiceDiagnostics({ read, onClose, now = () => Date.now() }: { read: () => Snapshot; onClose: () => void; now?: () => number }) {
  const [d, setD] = useState<Snapshot>(() => read());
  useEffect(() => {
    const id = setInterval(() => setD(read()), POLL_MS);
    return () => clearInterval(id);
  }, [read]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const at = now();
  const e = ears(d, at);
  const m = mouth(d);
  const never = t('diag.never');
  const since = (when: number) => (when ? t('diag.ago', { time: ago(when, at) }) : never);

  return (
    <aside className="nx-diag" role="dialog" aria-label={t('diag.title')}>
      <header className="nx-diag-head">
        <Icon name="mic" size={14} />
        <h2>{t('diag.title')}</h2>
        <button type="button" className="nx-icon-btn nx-icon-btn-small" onClick={onClose} aria-label={t('common.close')} title={t('common.close')}>
          <Icon name="close" size={14} />
        </button>
      </header>
      <p className="nx-diag-verdict" role="status" aria-live="polite">
        <span data-ok={e === 'ok' ? 'true' : e === 'off' ? undefined : 'false'}>{t(`diag.ears.${e}`)}</span>
        <span data-ok={m === 'ok' ? 'true' : m === 'not-yet' ? undefined : 'false'}>{t(`diag.mouth.${m}`)}</span>
      </p>

      <h3>{t('diag.listening')}</h3>
      <Meter level={d.micLevel} label={t('diag.micLevel')} />
      <dl>
        <Row label={t('diag.engine')} value={d.engine || '—'} bad={d.engine === 'error' || d.engine === 'stopped'} />
        <Row label={t('diag.call')} value={d.online ? t('diag.connected') : t('diag.notConnected')} bad={d.micOpen && !d.online} />
        <Row label={t('diag.mic')} value={d.micOpen ? t('diag.open') : t('diag.closed')} />
        <Row label={t('diag.micSound')} value={since(d.micSoundAt)} bad={d.micOpen && !d.micSoundAt} />
        <Row label={t('diag.speechStarts')} value={String(d.speechStarts)} />
        <Row label={t('diag.heard')} value={String(d.heard)} bad={d.micOpen && d.speechStarts > 0 && d.heard === 0} />
        <Row label={t('diag.lastHeard')} value={d.lastHeard ? `“${d.lastHeard}” · ${since(d.lastHeardAt)}` : never} />
      </dl>

      <h3>{t('diag.speaking')}</h3>
      <Meter level={d.botLevel} label={t('diag.botLevel')} />
      <dl>
        <Row label={t('diag.botTrack')} value={d.botTrack ? t('diag.yes') : t('diag.no')} bad={d.botStarts > 0 && !d.botTrack} />
        <Row label={t('diag.replies')} value={String(d.replies)} />
        <Row label={t('diag.botStarts')} value={String(d.botStarts)} />
        <Row label={t('diag.botSound')} value={since(d.botSoundAt)} bad={d.botStarts > 0 && !d.botSoundAt} />
      </dl>

      <h3>{t('diag.problems')}</h3>
      <dl>
        <Row label={t('diag.disconnects')} value={String(d.disconnects)} bad={d.disconnects > 0} />
        <Row label={t('diag.lastError')} value={d.lastError ? `${d.lastError} · ${since(d.lastErrorAt)}` : '—'} bad={Boolean(d.lastError)} />
      </dl>
      <p className="nx-diag-foot">{t('diag.hint')}</p>
    </aside>
  );
}
