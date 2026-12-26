import { useCallback, useEffect, useState } from 'react';
import { language, t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import {
  addDocFolder,
  docIndexStatus,
  onDocIndexEvent,
  reindexDocs,
  removeDocFolder,
  setDocIndex,
  type DocFail,
  type DocIndexStatus,
} from '../../services/docIndex';
import { Group, Loading, SaveStatus, Toggle, useSaveState } from '../settings/ui';
import { docsError, dx, type DocsKey } from './strings';
import '../../styles/mydocs.css';

export const when = (at: number) =>
  new Date(at).toLocaleString(language() === 'bn' ? 'bn-BD' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Settings → Brain → My documents: choose folders, switch meaning search on, see what is indexed.
 * A remote embedding server (another computer) gets no document text until the user switches that
 * on here, for that address only (doc-index.js).
 */
export function MyDocumentsGroup({ ipc }: { ipc: IpcClient }) {
  const save = useSaveState();
  const [status, setStatus] = useState<DocIndexStatus | null>(null);
  const [failed, setFailed] = useState<DocFail | null>(null);

  const load = useCallback(async () => {
    const res = await docIndexStatus(ipc);
    if (res.ok) {
      setStatus(res);
      setFailed(null);
    } else setFailed(res);
  }, [ipc]);

  useEffect(() => {
    void load();
    return onDocIndexEvent(ipc, () => void load());
  }, [ipc, load]);

  // Progress while a run is going (the busy event only says start and end).
  useEffect(() => {
    if (!status?.running) return undefined;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [status?.running, load]);

  const act = async (fn: () => Promise<DocIndexStatus | DocFail | { ok: true; started: boolean }>, note?: string) => {
    save.saving();
    const res = await fn();
    if (!res.ok) {
      // Closing the folder picker is a choice, not a failure (as in the notes folder section).
      if ('code' in res && res.code === 'cancelled') save.reset();
      else save.failed(docsError(res));
      return;
    }
    if ('folders' in res) setStatus(res);
    else void load();
    save.saved(note ?? t('settings.savedNow'));
  };

  if (!status) {
    if (failed?.code === 'locked') return <Group title={dx('mydocs.title')}><p className="nx-set-hint">{dx('mydocs.locked')}</p></Group>;
    return (
      <Group title={dx('mydocs.title')}>
        {/* No retry button here: the group reloads on every index event and when the section opens again. */}
        {failed ? <p className="nx-set-hint" data-kind="error">{docsError(failed)}</p> : <Loading />}
      </Group>
    );
  }

  const e = status.embedder;
  const last = status.lastRun;
  return (
    <Group title={dx('mydocs.title')} hint={dx('mydocs.intro')}>
      <Toggle
        label={dx('mydocs.enable')}
        checked={status.enabled}
        onChange={(on) => void act(() => setDocIndex(ipc, { enabled: on }))}
        disabled={save.busy}
        hint={dx('mydocs.enableHint')}
      />

      {/* Where meaning search runs: this PC, another computer (only with a yes), or nowhere (plain words). */}
      <div className="nx-mydocs-embed" data-place={e.place}>
        {e.place === 'none' && <p className="nx-set-hint">{dx('mydocs.meaningNone')}</p>}
        {e.place === 'local' && <p className="nx-set-hint">{dx('mydocs.meaningLocal', { host: e.host, model: e.model })}</p>}
        {e.place === 'remote' && (
          <>
            <p className="nx-mydocs-warn" role="note">
              {e.allowed ? dx('mydocs.remoteOn', { host: e.host }) : dx('mydocs.remoteWarn', { host: e.host })}
            </p>
            <Toggle
              label={dx('mydocs.allowRemote', { host: e.host })}
              checked={e.allowed}
              onChange={(on) => void act(() => setDocIndex(ipc, { allowRemote: on }))}
              disabled={save.busy}
              hint={dx('mydocs.allowRemoteHint')}
            />
          </>
        )}
        {e.problem && e.place !== 'none' && <p className="nx-set-hint" data-kind="warn">{dx('mydocs.problem', { code: e.problem })}</p>}
      </div>

      <h5 className="nx-mydocs-sub">{dx('mydocs.folders')}</h5>
      {status.folders.length === 0 ? (
        <p className="nx-set-hint">{dx('mydocs.noFolders')}</p>
      ) : (
        <ul className="nx-mydocs-folders">
          {status.folders.map((f) => (
            <li key={f.path} className="nx-mydocs-folder">
              <span className="nx-mydocs-path" title={f.path}>
                {f.path}
              </span>
              <span className="nx-mydocs-count">{dx('mydocs.folderCounts', { files: f.files, chunks: f.chunks })}</span>
              <button
                type="button"
                className="nx-btn nx-btn-small"
                title={dx('mydocs.removeHint')}
                disabled={save.busy}
                onClick={() => void act(() => removeDocFolder(ipc, f.path))}
              >
                {dx('mydocs.remove')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="nx-mydocs-actions">
        <button
          type="button"
          className="nx-btn nx-btn-small"
          disabled={save.busy || status.folders.length >= status.limits.folders}
          onClick={() => void act(() => addDocFolder(ipc))}
        >
          {dx('mydocs.addFolder')}
        </button>
        <span className="nx-set-hint">{dx('mydocs.maxFolders', { max: status.limits.folders })}</span>
      </div>

      <h5 className="nx-mydocs-sub">{dx('mydocs.status')}</h5>
      <p className="nx-set-hint" data-testid="mydocs-counts">
        {dx('mydocs.counts', { files: status.files, chunks: status.chunks, vectors: status.vectors })}{' '}
        {dx(status.mode === 'meaning' ? 'mydocs.modeMeaning' : 'mydocs.modeWords')}
      </p>
      {status.failed > 0 && <p className="nx-set-hint">{dx('mydocs.countsFailed', { failed: status.failed })}</p>}
      {status.running ? (
        <p className="nx-set-hint" role="status">
          <span className="nx-spinner" aria-hidden="true" />{' '}
          {status.progress ? dx('mydocs.running', { done: status.progress.done, total: status.progress.total }) : dx('mydocs.runningShort')}
        </p>
      ) : last ? (
        <>
          <p className="nx-set-hint">{dx('mydocs.lastRun', { when: when(last.at), added: last.added, updated: last.updated, removed: last.removed })}</p>
          {last.reason && <p className="nx-set-hint" data-kind="warn">{dx('mydocs.lastRunStopped', { why: whyText(last.reason) })}</p>}
        </>
      ) : (
        <p className="nx-set-hint">{dx('mydocs.neverRun')}</p>
      )}
      <div className="nx-mydocs-actions">
        <button
          type="button"
          className="nx-btn nx-btn-small"
          disabled={save.busy || status.running || !status.enabled || !status.folders.length}
          onClick={() => void act(() => reindexDocs(ipc, false), dx('mydocs.started'))}
        >
          {dx('mydocs.reindex')}
        </button>
        <button
          type="button"
          className="nx-btn nx-btn-small nx-btn-ghost"
          disabled={save.busy || status.running || !status.enabled || !status.folders.length}
          onClick={() => void act(() => reindexDocs(ipc, true), dx('mydocs.started'))}
        >
          {dx('mydocs.rebuild')}
        </button>
      </div>
      <p className="nx-set-hint">{dx('mydocs.reindexHint')}</p>
      <SaveStatus state={save.state} />
    </Group>
  );
}

function whyText(reason: string): string {
  const key = `mydocs.why.${reason}` as DocsKey;
  return key.startsWith('mydocs.why.') && key in WHY ? dx(key) : reason;
}

const WHY: Record<string, true> = {
  'mydocs.why.locked': true,
  'mydocs.why.off': true,
  'mydocs.why.closed': true,
  'mydocs.why.embed_failed': true,
  'mydocs.why.no_folders': true,
};
