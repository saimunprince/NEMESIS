import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { MemoryFile } from '../../types/ipc';
import { Blank } from '../../components/Blank';
import { ConfirmButton } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { LoadError, Loading, SaveStatus, useSaveState } from '../settings/ui';

type List = { kind: 'loading' } | { kind: 'off'; reason: string } | { kind: 'error' } | { kind: 'ready'; notes: MemoryFile[] };

const OFF_REASONS = new Set(['disabled', 'signed_out', 'not_initialised']);
/** The longest text main saves (electron/main/ipc/file-memory-handlers.js LIMITS.text). */
const MAX_TEXT = 65536;

export function fileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

/** The memory notes Jarvis keeps as files on this PC: read, change, delete, open the folder. */
export function MemoryFiles({ ipc }: { ipc: IpcClient }) {
  const [list, setList] = useState<List>({ kind: 'loading' });
  const [open, setOpen] = useState<string | null>(null);
  const wanted = useRef<string | null>(null);
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [readError, setReadError] = useState('');
  const act = useSaveState();

  const load = useCallback(async () => {
    const res = await ipc.invoke('file-memory:list');
    if (res && res.ok === true && Array.isArray(res.notes)) setList({ kind: 'ready', notes: res.notes.filter((n) => n && typeof n.path === 'string') });
    // Only "switched off" and "not available" are states; anything else (a crash, bad input) is an error with a retry.
    else if (res && res.ok === false && typeof res.reason === 'string' && OFF_REASONS.has(res.reason)) setList({ kind: 'off', reason: res.reason });
    else setList({ kind: 'error' });
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const show = async (path: string) => {
    wanted.current = path;
    act.reset();
    setReadError('');
    setOpen(path);
    setText('');
    setSaved('');
    const res = await ipc.invoke('file-memory:read', { path });
    // Another file was opened while this one was being read: its answer must not land in that one.
    if (wanted.current !== path) return;
    if (res && res.ok === true && typeof res.text === 'string') {
      setText(res.text);
      setSaved(res.text);
    } else setReadError((res && typeof res.text === 'string' && res.text) || t('mfiles.readFailed'));
  };

  const save = async () => {
    if (!open) return;
    act.saving();
    const res = await ipc.invoke('file-memory:save', { path: open, text });
    if (res && res.ok === true) {
      setSaved(text);
      act.saved();
      void load();
    } else if (res && res.ok === false && res.reason === 'too_long') act.failed(t('mfiles.tooLong'));
    else act.failed((res && typeof res.text === 'string' && res.text) || t('common.notSavedPlain'));
  };

  const remove = async () => {
    if (!open) return;
    act.saving();
    const res = await ipc.invoke('file-memory:delete', { path: open });
    if (res && res.ok === true) {
      setOpen(null);
      act.reset();
      void load();
    } else act.failed((res && typeof res.text === 'string' && res.text) || t('mfiles.deleteFailed'));
  };

  const openFolder = async () => {
    const res = await ipc.invoke('file-memory:open-folder');
    if (!res || res.ok !== true) act.failed(t('mfiles.folderFailed'));
  };

  const current = list.kind === 'ready' ? list.notes.find((n) => n.path === open) : undefined;

  return (
    <div className="nx-page-body nx-skills nx-mfiles">
      <section className="nx-skills-list" aria-label={t('mfiles.yours')}>
        <p className="nx-set-intro">{t('mfiles.intro')}</p>
        <div className="nx-row-buttons">
          <button type="button" className="nx-btn nx-btn-small" onClick={() => void openFolder()} disabled={list.kind !== 'ready'}>
            <Icon name="folder" size={14} />
            {t('mfiles.folder')}
          </button>
        </div>
        {list.kind === 'loading' && <Loading what={t('mfiles.what')} />}
        {list.kind === 'error' && <LoadError text={t('mfiles.listFailed')} onRetry={() => void load()} />}
        {list.kind === 'off' && <Blank icon="memory" compact>{list.reason === 'disabled' ? t('mfiles.disabled') : t('mfiles.signedOut')}</Blank>}
        {list.kind === 'ready' && !list.notes.length && <Blank icon="memory" compact>{t('mfiles.empty')}</Blank>}
        {list.kind === 'ready' && list.notes.length > 0 && (
          <ul className="nx-skill-rows">
            {list.notes.map((n) => (
              <li key={n.path}>
                <button type="button" className="nx-mfile-row" aria-current={open === n.path ? 'true' : undefined} onClick={() => void show(n.path)}>
                  <span className="nx-mfile-name">{n.name}</span>
                  {n.description && <span className="nx-mfile-desc">{n.description}</span>}
                  <span className="nx-micro">{[n.type, fileSize(n.size)].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="nx-skills-editor" aria-label={t('mfiles.editor')}>
        {!open && <Blank icon="memory">{t('mfiles.pick')}</Blank>}
        {open && readError && (
          <p className="nx-set-hint" data-kind="error" role="alert">
            {readError}
          </p>
        )}
        {open && !readError && (
          <div className="nx-mfile-edit">
            <h3 className="nx-set-section-title">{current?.name ?? open}</h3>
            <label className="nx-visually-hidden" htmlFor="nx-mfile-text">
              {t('mfiles.text')}
            </label>
            <textarea id="nx-mfile-text" className="nx-input nx-mfile-text" value={text} maxLength={MAX_TEXT} onChange={(e) => { act.reset(); setText(e.target.value); }} spellCheck={false} />
            <div className="nx-set-actions">
              <button type="button" className="nx-btn nx-btn-primary" onClick={() => void save()} disabled={act.busy || text === saved}>
                {t('common.save')}
              </button>
              <ConfirmButton label={t('common.delete')} question={t('mfiles.deleteQ')} yes={t('common.delete')} onConfirm={() => void remove()} disabled={act.busy} small={false} />
            </div>
            <SaveStatus state={act.state} />
          </div>
        )}
      </section>
    </div>
  );
}
