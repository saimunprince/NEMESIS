import { t } from '../../../i18n';
import { Icon } from '../../../components/Icon';
import { asMadeFile, type MadeFile } from '../../../services/docFiles';
import { FileCard } from '../../docs/FileCard';
import type { PanelDefinition, PanelProps } from '../registry';

/**
 * The `files` panel: the documents and pictures Jarvis made (the conversation's file cards), kept
 * with this workspace. Files made in this session can be kept here; kept ones stay after a restart.
 * Opening goes through docs-handlers.js, which only accepts files inside Documents\Jarvis.
 */
export interface FilesPanelState {
  files: MadeFile[];
}

export const MAX_KEPT_FILES = 50;

export function restoreFiles(raw: unknown): FilesPanelState {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { files?: unknown }).files) ? (raw as { files: unknown[] }).files : [];
  const seen = new Set<string>();
  const files: MadeFile[] = [];
  for (const item of list) {
    const f = asMadeFile(item);
    if (f && !seen.has(f.path)) {
      seen.add(f.path);
      files.push(f);
    }
    if (files.length >= MAX_KEPT_FILES) break;
  }
  return { files };
}

function FilesPanel({ state, save, ctx }: PanelProps<FilesPanelState>) {
  const kept = new Set(state.files.map((f) => f.path));
  const fresh = ctx.madeFiles.filter((f) => !kept.has(f.path));
  const keep = (f: MadeFile) => save({ files: [f, ...state.files].slice(0, MAX_KEPT_FILES) });
  const drop = (f: MadeFile) => save({ files: state.files.filter((x) => x.path !== f.path) });

  return (
    <div className="nx-ws-files">
      {state.files.length === 0 && fresh.length === 0 && (
        <div className="nx-ws-emptybox">
          <Icon name="folder" size={26} />
          <p>{t('ws.files.empty')}</p>
          <p className="nx-set-hint">{t('ws.files.emptyHint')}</p>
        </div>
      )}
      {state.files.length > 0 && (
        <section aria-label={t('ws.files.kept')}>
          <h3 className="nx-micro">{t('ws.files.kept')}</h3>
          <ul className="nx-ws-list">
            {state.files.map((f) => (
              <li key={f.path} className="nx-ws-file">
                <FileCard file={f} ipc={ctx.ipc} />
                <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => drop(f)}>
                  {t('ws.files.unkeep')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {fresh.length > 0 && (
        <section aria-label={t('ws.files.session')}>
          <h3 className="nx-micro">{t('ws.files.session')}</h3>
          <ul className="nx-ws-list">
            {fresh.map((f) => (
              <li key={f.path} className="nx-ws-file">
                <FileCard file={f} ipc={ctx.ipc} />
                <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => keep(f)}>
                  <Icon name="pin" size={12} /> {t('ws.files.keep')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export const filesPanel: PanelDefinition<FilesPanelState> = {
  type: 'files',
  title: 'ws.panel.files',
  icon: 'folder',
  component: FilesPanel,
  serialize: (s) => ({ files: s.files.map((f) => ({ ...f })) }),
  restore: restoreFiles,
};
