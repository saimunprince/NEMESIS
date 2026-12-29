import { useEffect, useState } from 'react';
import { dateFormat, t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { DataEraseInfo, LegalDoc } from '../../types/ipc';
import { Group, SaveStatus, Toggle, useSaveState } from './ui';

const DAY = dateFormat({ dateStyle: 'medium', timeStyle: 'short' });

/** Opens one of the bundled legal documents in the browser (main/ipc/privacy-handlers.js). */
export function LegalLinks({ ipc, docs = ['privacy', 'terms', 'eula'] }: { ipc: IpcClient; docs?: LegalDoc[] }) {
  const act = useSaveState();
  const label: Record<LegalDoc, string> = { privacy: t('privacy.policy'), terms: t('privacy.terms'), eula: t('privacy.eula') };
  const open = async (doc: LegalDoc) => {
    act.reset();
    const r = await ipc.invoke('legal:open', { doc });
    if (!r || r.ok !== true) act.failed(t('privacy.openFailed'));
  };
  return (
    <>
      <div className="nx-row-buttons">
        {docs.map((doc) => (
          <button key={doc} type="button" className="nx-btn" data-legal={doc} onClick={() => void open(doc)}>
            {label[doc]}
          </button>
        ))}
      </div>
      <SaveStatus state={act.state} />
    </>
  );
}

/**
 * "Share anonymous usage statistics" (electron/services/usage-sharing.js). Off unless the user
 * turns it on; while off, nothing about finished tasks is sent.
 */
export function UsageSharingToggle({ ipc }: { ipc: IpcClient }) {
  const [on, setOn] = useState<boolean | null>(null);
  const act = useSaveState();
  useEffect(() => {
    let live = true;
    void Promise.resolve(ipc.invoke('usage-sharing:get'))
      .then((r) => {
        if (live && r && r.ok === true) setOn(r.on === true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ipc]);
  const change = async (next: boolean) => {
    act.saving();
    const r = await ipc.invoke('usage-sharing:set', { on: next });
    if (r && r.ok === true) {
      setOn(r.on === true);
      act.saved(r.on ? t('privacy.usageOn') : t('privacy.usageOff'));
    } else if ((r as { code?: string } | null)?.code === 'locked') act.failed(t('erase.locked'));
    else act.failed(t('privacy.usageFailed'));
  };
  // No switch until the app has said where it stands (a switch showing a guess would mislead).
  if (on === null) return null;
  return (
    <div data-usage-sharing="">
      <Toggle label={t('privacy.usageLabel')} hint={t('privacy.usageHint')} checked={on} disabled={act.busy} onChange={(v) => void change(v)} />
      <SaveStatus state={act.state} />
    </div>
  );
}

const isInfo = (v: unknown): v is DataEraseInfo => Boolean(v && typeof v === 'object' && (v as DataEraseInfo).ok === true && Array.isArray((v as DataEraseInfo).targets));

/**
 * Settings > Account, "Your data": the privacy documents, the usage-statistics switch, the memory
 * export, and "Delete all my data". Deleting asks twice here (the button, then the typed word) and once more in a window of
 * the main process; then the app restarts and erases everything at its next start.
 */
export function PrivacyDataGroup({ ipc }: { ipc: IpcClient }) {
  const [info, setInfo] = useState<DataEraseInfo | null>(null);
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  const [erasing, setErasing] = useState(false);
  const exp = useSaveState();
  const act = useSaveState();

  useEffect(() => {
    let live = true;
    void Promise.resolve(ipc.invoke('data:erase-info'))
      .then((r) => {
        if (live && isInfo(r)) setInfo(r);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ipc]);

  const word = t('erase.word');
  const typedOk = typed.trim().toLocaleUpperCase() === word.toLocaleUpperCase() || typed.trim().toUpperCase() === 'DELETE';

  const exportMemory = async () => {
    exp.saving();
    const res = await ipc.invoke('memory:export');
    if (res && res.ok === true) exp.saved(t('memory.exported', { file: res.file }));
    else if ((res as { reason?: string } | null)?.reason === 'cancelled') exp.reset();
    else exp.failed(t('memory.exportFailed'));
  };

  const erase = async () => {
    if (!typedOk || !info) return;
    setErasing(true);
    act.saving();
    const r = await ipc.invoke('data:erase-all', { confirm: info.token });
    if (r && r.ok === true) {
      act.saved(t('erase.working'));
      return;
    }
    setErasing(false);
    const code = (r as { code?: string } | null)?.code;
    if (code === 'canceled') act.saved(t('erase.canceled'));
    else if (code === 'locked') act.failed(t('erase.locked'));
    else if (code === 'prove_first' || code === 'not_allowed' || code === 'confirm_needed' || code === 'store_fault') act.failed(t('erase.notAllowed'));
    else act.failed(t('erase.failed', { text: (r as { message?: string } | null)?.message || code || '?' }));
  };

  const cancel = () => {
    setAsking(false);
    setTyped('');
    act.reset();
  };

  return (
    <Group title={t('privacy.group')} hint={t('privacy.hint')}>
      <LegalLinks ipc={ipc} docs={['privacy', 'terms']} />
      <UsageSharingToggle ipc={ipc} />
      <div className="nx-row-buttons">
        <button type="button" className="nx-btn" onClick={() => void exportMemory()} disabled={exp.busy}>
          {t('privacy.exportMemory')}
        </button>
      </div>
      <SaveStatus state={exp.state} />
      {info?.lastErase && (
        <p className="nx-set-hint" data-last-erase="">
          {t('erase.last', { date: DAY.format(info.lastErase.at) })}
          {info.lastErase.left.length > 0 && ` ${t('erase.lastLeft', { names: info.lastErase.left.join(', ') })}`}
        </p>
      )}
      {!asking && (
        <div className="nx-row-buttons">
          <button type="button" className="nx-btn nx-btn-danger" data-erase-start="" onClick={() => setAsking(true)} disabled={!info}>
            {t('erase.start')}
          </button>
        </div>
      )}
      {asking && info && (
        <div className="nx-erase" role="group" aria-labelledby="nx-erase-title">
          <p id="nx-erase-title" className="nx-set-current">
            <strong>{t('erase.title')}</strong>
          </p>
          <p className="nx-set-hint">{t('erase.what')}</p>
          <ul className="nx-erase-list">
            {info.targets
              .filter((x) => x.kind !== 'contents')
              .concat(info.targets.filter((x) => x.kind === 'contents'))
              .map((x) => (
                <li key={x.path}>
                  <code>{x.path}</code>
                </li>
              ))}
          </ul>
          <p className="nx-set-hint">{t('erase.notCloud')}</p>
          <p className="nx-set-hint" data-kind="error">
            {t('erase.cannotUndo')}
          </p>
          <label className="nx-set-label" htmlFor="nx-erase-word">
            {t('erase.typeLabel', { word })}
          </label>
          <input id="nx-erase-word" className="nx-input" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} disabled={erasing} />
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-danger" data-erase-confirm="" onClick={() => void erase()} disabled={!typedOk || erasing} title={!typedOk ? t('why.typeWordFirst') : undefined}>
              {t('erase.confirm')}
            </button>
            <button type="button" className="nx-btn" onClick={cancel} disabled={erasing}>
              {t('erase.cancel')}
            </button>
          </div>
        </div>
      )}
      <SaveStatus state={act.state} />
    </Group>
  );
}
