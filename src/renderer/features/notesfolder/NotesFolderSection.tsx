import { useCallback, useEffect, useId, useState } from 'react';
import { assistantName, t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { Select } from '../../components/Select';
import {
  DEFAULT_WRITE_FOLDER,
  notesStatus,
  onNotesEvent,
  pickNotesFolder,
  removeNotes,
  setNotes,
  type NotesFail,
  type NotesStatus,
} from '../../services/notesFolder';
import { Group, LoadError, Loading, SaveStatus, Section, Toggle, useSaveState } from '../settings/ui';
import '../../styles/mydocs.css';

/**
 * The two standing-notes file names the engine looks for. They are file names, not the assistant's
 * name: they go in through placeholders, so a renamed assistant does not rename them.
 */
const AGENTS_FILE = 'AGENTS.md';
const OWN_FILE = 'JARVIS.md';
const NONE = '';

/** A string with the assistant's name filled in (never written into the strings themselves). */
export function nx(key: MessageKey, vars: Record<string, string | number> = {}): string {
  return t(key, { name: assistantName(), agentsFile: AGENTS_FILE, ownFile: OWN_FILE, ...vars });
}

const PROBLEMS = new Set(['missing', 'not_folder', 'drive_root', 'system_folder', 'too_broad', 'app_data', 'refused', 'bad_path']);
const ERRORS = new Set(['locked', 'owner_only', 'write_in_read_only', 'no_folder', 'index_not_deleted', 'bad_request']);

/** The user's words for a refusal from main. */
export function notesError(res: NotesFail): string {
  if (PROBLEMS.has(res.code)) return nx(`notesdir.problem.${res.code}` as MessageKey);
  if (ERRORS.has(res.code)) return nx(`notesdir.err.${res.code}` as MessageKey);
  return nx('notesdir.err.failed');
}

/**
 * Settings > Memory: your own notes folder as a second brain (plan R19; electron/services/notes-folder.js).
 * Off by default. The folder comes from the main-process picker only; read-only folders (default
 * "_raw") and the one write folder (default "_jarvis") are names inside it, checked again by main.
 * "Remove" clears the setting and deletes the search index, so no copy stays.
 */
export function NotesFolderSection({ ipc }: { ipc: IpcClient }) {
  const save = useSaveState();
  const [status, setStatus] = useState<NotesStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState<NotesFail | null>(null);
  const [pendingRo, setPendingRo] = useState(NONE);
  const [asking, setAsking] = useState(false);
  const roId = useId();
  const writeId = useId();

  const load = useCallback(async () => {
    const res = await notesStatus(ipc);
    if (res.ok) {
      setStatus(res);
      setLoadFailed(null);
    } else setLoadFailed(res);
  }, [ipc]);

  useEffect(() => {
    void load();
    return onNotesEvent(ipc, () => void load());
  }, [ipc, load]);

  const act = async (fn: () => Promise<NotesStatus | NotesFail>, note?: string) => {
    save.saving();
    const res = await fn();
    if (!res.ok) {
      if (res.code === 'cancelled') save.reset();
      else save.failed(notesError(res));
      return false;
    }
    setStatus(res);
    save.saved(note ?? t('common.saved'));
    return true;
  };

  if (!status) {
    return (
      <Section id="nx-set-memory" title={nx('notesdir.title')} intro={nx('notesdir.intro')}>
        {loadFailed ? (
          loadFailed.code === 'locked' ? <p className="nx-set-hint">{nx('notesdir.err.locked')}</p> : <LoadError text={nx('notesdir.err.load')} onRetry={() => void load()} />
        ) : (
          <Loading />
        )}
      </Section>
    );
  }

  const busy = save.busy;
  const hasFolder = Boolean(status.folder);
  const roCandidates = [...new Set(['_raw', ...status.subfolders])].filter(
    (name) => !status.readOnly.some((r) => r.toLowerCase() === name.toLowerCase()) && name.toLowerCase() !== (status.writeFolder ?? '').toLowerCase(),
  );
  const roChoice = roCandidates.includes(pendingRo) ? pendingRo : NONE;
  const writeNames = [...new Set([DEFAULT_WRITE_FOLDER, ...status.subfolders, ...(status.writeFolder ? [status.writeFolder] : [])])].filter(
    (name) => !status.readOnly.some((r) => r.toLowerCase() === name.toLowerCase()),
  );
  const writeOptions = [
    ...writeNames.map((name) => ({
      value: name,
      label: status.subfolders.some((s) => s.toLowerCase() === name.toLowerCase()) || !hasFolder ? name : nx('notesdir.writeMissing', { folder: name }),
    })),
    { value: NONE, label: nx('notesdir.writeNone') },
  ];
  const index = status.index;

  return (
    <Section id="nx-set-memory" title={nx('notesdir.title')} intro={nx('notesdir.intro')}>
      <Group>
        <Toggle
          label={nx('notesdir.enable')}
          checked={status.enabled}
          onChange={(on) => void act(() => setNotes(ipc, { enabled: on }))}
          disabled={busy || !hasFolder}
          hint={nx('notesdir.enableHint')}
        />
        {status.people && <p className="nx-set-hint" role="note">{nx('notesdir.people')}</p>}
      </Group>

      <Group title={nx('notesdir.folder')} hint={nx('notesdir.chooseHint')}>
        {hasFolder ? (
          <ul className="nx-mydocs-folders">
            <li className="nx-mydocs-folder" data-testid="notes-folder">
              <span className="nx-mydocs-path" title={status.folder ?? ''}>
                {status.folder}
              </span>
              <span />
              <span />
            </li>
          </ul>
        ) : (
          <p className="nx-set-hint">{nx('notesdir.noFolder')}</p>
        )}
        {status.folderProblem && (
          <p className="nx-set-hint" data-kind="warn" role="alert">
            {notesError({ ok: false, code: status.folderProblem })}
          </p>
        )}
        <div className="nx-mydocs-actions">
          <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => void act(() => pickNotesFolder(ipc))}>
            {nx(hasFolder ? 'notesdir.change' : 'notesdir.choose')}
          </button>
        </div>
      </Group>

      {hasFolder && (
        <Group title={nx('notesdir.readOnly')} hint={nx('notesdir.readOnlyHint')}>
          {status.readOnly.length === 0 ? (
            <p className="nx-set-hint">{nx('notesdir.readOnlyNone')}</p>
          ) : (
            <ul className="nx-mydocs-folders" data-testid="notes-readonly">
              {status.readOnly.map((name) => (
                <li key={name} className="nx-mydocs-folder">
                  <span className="nx-mydocs-path">{name}</span>
                  <span />
                  <button
                    type="button"
                    className="nx-btn nx-btn-small"
                    aria-label={nx('notesdir.removeItemLabel', { folder: name })}
                    disabled={busy}
                    onClick={() => void act(() => setNotes(ipc, { readOnly: status.readOnly.filter((r) => r !== name) }))}
                  >
                    {nx('notesdir.removeItem')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="nx-mydocs-actions">
            <label className="nx-set-label" htmlFor={roId}>
              {nx('notesdir.pickSub')}
            </label>
            <Select
              id={roId}
              value={roChoice}
              onChange={setPendingRo}
              disabled={busy || roCandidates.length === 0}
              options={[{ value: NONE, label: roCandidates.length ? nx('notesdir.pickSub') : nx('notesdir.noSub'), disabled: true }, ...roCandidates.map((name) => ({ value: name, label: name }))]}
            />
            <button
              type="button"
              className="nx-btn nx-btn-small"
              disabled={busy || !roChoice}
              onClick={() =>
                void act(() => setNotes(ipc, { readOnly: [...status.readOnly, roChoice] })).then((done) => {
                  if (done) setPendingRo(NONE);
                })
              }
            >
              {nx('notesdir.add')}
            </button>
          </div>
        </Group>
      )}

      {hasFolder && (
        <Group hint={nx('notesdir.writeHint')}>
          <label className="nx-set-label" htmlFor={writeId}>
            {nx('notesdir.write')}
          </label>
          <Select
            id={writeId}
            value={status.writeFolder ?? NONE}
            onChange={(value) => void act(() => setNotes(ipc, { writeFolder: value === NONE ? null : value }))}
            disabled={busy}
            options={writeOptions}
          />
        </Group>
      )}

      {hasFolder && (
        <Group>
          <p className="nx-set-hint" data-testid="notes-index" role="status">
            {index?.running ? nx('notesdir.indexing') : index && index.files > 0 ? nx('notesdir.indexed', { files: index.files }) : nx('notesdir.notIndexed')}
          </p>
          <p className="nx-set-hint">{nx('notesdir.web')}</p>
          <p className="nx-set-hint">{nx('notesdir.localOnly')}</p>
        </Group>
      )}

      {hasFolder && (
        <Group hint={nx('notesdir.removeHint')}>
          {asking ? (
            <div className="nx-mydocs-actions" role="group" aria-label={nx('notesdir.removeAsk')}>
              <span className="nx-set-hint">{nx('notesdir.removeAsk')}</span>
              <button
                type="button"
                className="nx-btn nx-btn-small nx-btn-danger"
                disabled={busy}
                onClick={() =>
                  void act(() => removeNotes(ipc), nx('notesdir.removed')).then(() => {
                    setAsking(false);
                    setPendingRo(NONE);
                  })
                }
              >
                {nx('notesdir.removeYes')}
              </button>
              <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={busy} onClick={() => setAsking(false)}>
                {nx('notesdir.removeNo')}
              </button>
            </div>
          ) : (
            <div className="nx-mydocs-actions">
              <button type="button" className="nx-btn nx-btn-small nx-btn-danger" disabled={busy} onClick={() => setAsking(true)}>
                {nx('notesdir.remove')}
              </button>
            </div>
          )}
        </Group>
      )}
      <SaveStatus state={save.state} />
    </Section>
  );
}
