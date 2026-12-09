import { useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { docExists, openDoc, revealDoc, sizeText, type DocKind, type MadeFile } from '../../services/docFiles';
import { docsError, docsText } from './strings';
import { ImageCard } from '../images/ImageCard';
import '../../styles/docs.css';

/** The letter on the type badge (W / X / P), drawn here so no shared icon set changes. */
const LETTER: Record<DocKind, string> = { docx: 'W', xlsx: 'X', pptx: 'P', png: '' };

function TypeBadge({ kind }: { kind: DocKind }) {
  return (
    <svg className="nx-doc-badge" data-kind={kind} width="30" height="36" viewBox="0 0 30 36" aria-hidden="true" focusable="false">
      <path d="M4 1.5h15l7 7v24a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-29a2 2 0 0 1 2-2z" className="nx-doc-badge-page" />
      <path d="M19 1.5v7h7" className="nx-doc-badge-fold" />
      <text x="14" y="26" textAnchor="middle" className="nx-doc-badge-letter">
        {LETTER[kind]}
      </text>
    </svg>
  );
}

/**
 * A Word / Excel / PowerPoint file Jarvis made, as a card in the chat: type, name, size, and
 * Open / Show in folder. On show it asks once whether the file is still there (an "undo that"
 * deletes it), and says so instead of offering buttons that cannot work.
 */
export function FileCard({ file, ipc }: { file: MadeFile; ipc: IpcClient }) {
  // A picture Jarvis made (B6): the same card in its picture form (preview, AI-generated, Copy).
  return file.kind === 'png' ? <ImageCard file={file} ipc={ipc} /> : <DocCard file={file} ipc={ipc} />;
}

function DocCard({ file, ipc }: { file: MadeFile; ipc: IpcClient }) {
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState<'' | 'open' | 'reveal'>('');
  const [error, setError] = useState('');
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void docExists(ipc, file.path).then((exists) => {
      if (alive.current && exists === false) setGone(true);
    });
    return () => {
      alive.current = false;
    };
  }, [ipc, file.path]);

  const act = async (what: 'open' | 'reveal') => {
    setBusy(what);
    setError('');
    const res = what === 'open' ? await openDoc(ipc, file.path) : await revealDoc(ipc, file.path);
    if (!alive.current) return;
    setBusy('');
    if (res.ok) return;
    if (res.code === 'missing') setGone(true);
    else setError(docsError(res.code));
  };

  const kind = docsText(`docs.kind.${file.kind as Exclude<DocKind, 'png'>}`);
  const size = sizeText(file.size);
  return (
    <div className="nx-doc-card" data-kind={file.kind} data-gone={gone || undefined} role="group" aria-label={docsText('docs.cardLabel', { kind, name: file.name })}>
      <TypeBadge kind={file.kind} />
      <div className="nx-doc-info">
        <span className="nx-doc-name" title={file.path}>
          {file.name}
        </span>
        <span className="nx-doc-meta">
          {kind}
          {size && ` · ${size}`}
        </span>
        {gone && <span className="nx-doc-note">{docsText('docs.gone')}</span>}
        {!gone && error && (
          <span className="nx-doc-note" role="alert">
            {error}
          </span>
        )}
      </div>
      {!gone && (
        <div className="nx-doc-acts">
          <button type="button" className="nx-btn nx-btn-small nx-doc-open" onClick={() => void act('open')} disabled={busy !== ''} title={docsText('docs.openHint', { name: file.name })}>
            {docsText('docs.open')}
          </button>
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => void act('reveal')} disabled={busy !== ''} title={docsText('docs.revealHint', { name: file.name })}>
            {docsText('docs.reveal')}
          </button>
        </div>
      )}
    </div>
  );
}
