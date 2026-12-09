import { useEffect, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { copyImageDoc, docExists, openDoc, previewDoc, revealDoc, sizeText, type MadeFile } from '../../services/docFiles';
import { docsError, docsText } from '../docs/strings';
import { imagesError, imagesText } from './strings';
import '../../styles/docs.css';
import '../../styles/images.css';

/**
 * A picture Jarvis made (feature B6), as the chat's file card in its picture form: the preview,
 * "AI-generated", name and size, and Open / Show in folder / Copy. Like the document card it asks
 * once whether the file is still there (an "undo that" deletes it) and then says so instead of
 * offering buttons that cannot work. The preview comes from the main process (docs:preview, only
 * a PNG inside Documents\Jarvis\Images); when it cannot be read the card says "Preview unavailable".
 */
export function ImageCard({ file, ipc }: { file: MadeFile; ipc: IpcClient }) {
  const [gone, setGone] = useState(false);
  const [src, setSrc] = useState('');
  const [noPreview, setNoPreview] = useState(false);
  const [busy, setBusy] = useState<'' | 'open' | 'reveal' | 'copy'>('');
  const [note, setNote] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void docExists(ipc, file.path).then((exists) => {
      if (alive.current && exists === false) setGone(true);
    });
    void previewDoc(ipc, file.path).then((res) => {
      if (!alive.current) return;
      if (res.ok) setSrc(res.dataUrl);
      else if (res.code === 'missing') setGone(true);
      else setNoPreview(true);
    });
    return () => {
      alive.current = false;
    };
  }, [ipc, file.path]);

  const act = async (what: 'open' | 'reveal' | 'copy') => {
    setBusy(what);
    setNote(null);
    const res = what === 'open' ? await openDoc(ipc, file.path) : what === 'reveal' ? await revealDoc(ipc, file.path) : await copyImageDoc(ipc, file.path);
    if (!alive.current) return;
    setBusy('');
    if (res.ok) {
      if (what === 'copy') setNote({ kind: 'ok', text: imagesText('images.copied.ok') });
      return;
    }
    if (res.code === 'missing') setGone(true);
    else setNote({ kind: 'error', text: imagesError(res.code) ?? docsError(res.code) });
  };

  const size = sizeText(file.size);
  return (
    <div className="nx-doc-card nx-img-card" data-kind="png" data-gone={gone || undefined} role="group" aria-label={imagesText('images.cardLabel', { name: file.name })}>
      <div className="nx-img-preview">
        {src && !gone ? (
          <img src={src} alt={imagesText('images.previewAlt', { name: file.name })} />
        ) : (
          <span className="nx-img-preview-off">{gone ? '' : noPreview ? imagesText('images.previewOff') : <span className="nx-spinner" aria-hidden="true" />}</span>
        )}
      </div>
      <div className="nx-doc-info">
        <span className="nx-img-ai" title={imagesText('images.aiHint')}>
          {imagesText('images.ai')}
        </span>
        <span className="nx-doc-name" title={file.path}>
          {file.name}
        </span>
        <span className="nx-doc-meta">
          {imagesText('images.kind')}
          {size && ` · ${size}`}
        </span>
        {gone && <span className="nx-doc-note">{docsText('docs.gone')}</span>}
        {!gone && note && (
          <span className="nx-doc-note" data-kind={note.kind} role={note.kind === 'error' ? 'alert' : 'status'}>
            {note.text}
          </span>
        )}
        {!gone && (
          <div className="nx-doc-acts nx-img-acts">
            <button type="button" className="nx-btn nx-btn-small nx-doc-open" onClick={() => void act('open')} disabled={busy !== ''} title={docsText('docs.openHint', { name: file.name })}>
              {docsText('docs.open')}
            </button>
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => void act('reveal')} disabled={busy !== ''} title={imagesText('images.revealHint', { name: file.name })}>
              {docsText('docs.reveal')}
            </button>
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => void act('copy')} disabled={busy !== ''} title={imagesText('images.copyHint', { name: file.name })}>
              {imagesText('images.copy')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
