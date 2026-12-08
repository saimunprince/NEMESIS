import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { PhotoMemory, PhotoOpen } from '../../types/ipc';
import { Blank } from '../../components/Blank';
import { ConfirmButton } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { LoadError, Loading, SaveStatus, useSaveState } from '../settings/ui';
import { MemoryFace, WhoIsThis } from './MemoryFace';

type List = { kind: 'loading' } | { kind: 'off' } | { kind: 'error' } | { kind: 'ready'; photos: PhotoMemory[] };

const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const MAX_FILE = 40 * 1024 * 1024;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function Thumb({ ipc, photo }: { ipc: IpcClient; photo: PhotoMemory }) {
  const [src, setSrc] = useState('');
  // Asked for only once the card is (nearly) on screen; at once where that cannot be watched.
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (seen || !box.current) return undefined;
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setSeen(true);
      },
      { rootMargin: '200px' },
    );
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [seen]);
  useEffect(() => {
    let alive = true;
    if (photo.missing || !seen) return undefined;
    void ipc.invoke('visual-memory:thumb', { path: photo.rel, side: 360 }).then((res) => {
      if (alive && res && res.ok === true && typeof res.dataUrl === 'string') setSrc(res.dataUrl);
    });
    return () => {
      alive = false;
    };
  }, [ipc, photo.rel, photo.missing, photo.updatedAt, seen]);
  return src ? <img src={src} alt="" /> : <span ref={box} className="nx-photo-none" aria-hidden="true"><Icon name="visual" size={22} /></span>;
}

/** Picture memories: the album Jarvis keeps on this PC. Add one, look at one, forget one. */
export function MemoryPhotos({ ipc }: { ipc: IpcClient }) {
  const [list, setList] = useState<List>({ kind: 'loading' });
  const [open, setOpen] = useState<{ rel: string; data: PhotoOpen | null; error: string } | null>(null);
  const [title, setTitle] = useState('');
  const [story, setStory] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const add = useSaveState();
  const act = useSaveState();

  const load = useCallback(async () => {
    const res = await ipc.invoke('visual-memory:photos');
    if (res && res.ok === true && Array.isArray(res.photos)) setList({ kind: 'ready', photos: res.photos.filter((p) => p && typeof p.rel === 'string') });
    else if (res && res.ok === false && res.reason === 'signed_out') setList({ kind: 'off' });
    else setList({ kind: 'error' });
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const show = async (rel: string) => {
    act.reset();
    setOpen({ rel, data: null, error: '' });
    const res = await ipc.invoke('visual-memory:open', { path: rel });
    setOpen((cur) => {
      if (!cur || cur.rel !== rel) return cur;
      return res && res.ok === true ? { rel, data: res, error: '' } : { rel, data: null, error: (res && typeof res.text === 'string' && res.text) || t('photos.openFailed') };
    });
  };

  const forget = async () => {
    if (!open) return;
    act.saving();
    const res = await ipc.invoke('visual-memory:forget', { path: open.rel });
    if (res && res.ok === true) {
      setOpen(null);
      act.reset();
      void load();
    } else act.failed((res && typeof res.text === 'string' && res.text) || t('photos.forgetFailed'));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return add.failed(t('photos.pickFirst'));
    if (file.size > MAX_FILE) return add.failed(t('photos.tooLarge'));
    add.saving();
    let data = '';
    try {
      data = await readAsDataUrl(file);
    } catch {
      return add.failed(t('photos.unreadable'));
    }
    const res = await ipc.invoke('visual-memory:save', { image: { data }, title: title.trim(), story: story.trim(), source: 'upload' });
    if (res && res.ok === true) {
      setFile(null);
      setTitle('');
      setStory('');
      if (fileInput.current) fileInput.current.value = '';
      add.saved(t('photos.saved'));
      void load();
    } else add.failed((res && typeof res.text === 'string' && res.text) || t('photos.saveFailed'));
  };

  return (
    <div className="nx-page-body nx-photos">
      <section className="nx-photos-main" aria-label={t('photos.album')}>
        {/* The user's own face, as Jarvis knows it (kept apart from the album, on this PC). */}
        <MemoryFace ipc={ipc} onAlbumChanged={() => void load()} />
        <form className="nx-set-group nx-photo-add" onSubmit={(e) => void submit(e)} noValidate>
          <h4 className="nx-micro nx-set-group-title">{t('photos.add')}</h4>
          <div className="nx-photo-add-row">
            <label className="nx-btn nx-photo-pick">
              <Icon name="plus" size={14} />
              <span>{file ? file.name : t('photos.choose')}</span>
              <input ref={fileInput} type="file" accept="image/jpeg,image/png" className="nx-visually-hidden" onChange={(e) => { add.reset(); setFile(e.target.files?.[0] ?? null); }} aria-label={t('photos.choose')} />
            </label>
            <input className="nx-input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder={t('photos.titlePh')} aria-label={t('photos.title')} />
          </div>
          <textarea className="nx-input nx-feedback-text" rows={2} value={story} maxLength={8000} onChange={(e) => setStory(e.target.value)} placeholder={t('photos.storyPh')} aria-label={t('photos.story')} />
          <div className="nx-set-actions">
            <button type="submit" className="nx-btn nx-btn-primary" disabled={add.busy || list.kind !== 'ready'}>
              {t('photos.remember')}
            </button>
          </div>
          <SaveStatus state={add.state} />
        </form>
        {list.kind === 'loading' && <Loading what={t('photos.what')} />}
        {list.kind === 'error' && <LoadError text={t('photos.listFailed')} onRetry={() => void load()} />}
        {list.kind === 'off' && <Blank icon="visual">{t('photos.off')}</Blank>}
        {list.kind === 'ready' && !list.photos.length && <Blank icon="visual">{t('photos.empty')}</Blank>}
        {list.kind === 'ready' && list.photos.length > 0 && (
          <ul className="nx-photo-grid">
            {list.photos.map((p) => (
              <li key={p.rel}>
                <button type="button" className="nx-photo-card" aria-current={open?.rel === p.rel ? 'true' : undefined} onClick={() => void show(p.rel)}>
                  <span className="nx-photo-thumb">
                    <Thumb ipc={ipc} photo={p} />
                  </span>
                  <span className="nx-photo-title">{p.title || t('photos.untitled')}</span>
                  <span className="nx-micro">{p.missing ? t('photos.missing') : dayFmt.format(new Date(p.createdAt))}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="nx-mem-detail nx-photo-detail" aria-label={t('photos.details')}>
        {!open && <Blank icon="visual">{t('photos.pick')}</Blank>}
        {open && !open.data && !open.error && <Loading what={t('photos.what')} />}
        {open && open.error && (
          <p className="nx-set-hint" data-kind="error" role="alert">
            {open.error}
          </p>
        )}
        {open && open.data && (
          <>
            {open.data.dataUrl ? <img className="nx-photo-big" src={open.data.dataUrl} alt={open.data.title || t('photos.untitled')} /> : <p className="nx-set-empty">{t('photos.missing')}</p>}
            <h3 className="nx-set-section-title">{open.data.title || t('photos.untitled')}</h3>
            {open.data.description && <p className="nx-set-intro">{open.data.description}</p>}
            {open.data.body && <p className="nx-photo-body">{open.data.body}</p>}
            <WhoIsThis ipc={ipc} dataUrl={open.data.dataUrl} />
          </>
        )}
        {open && (
          <div className="nx-set-actions">
            <ConfirmButton label={t('photos.forget')} question={t('photos.forgetQ')} yes={t('photos.forget')} onConfirm={() => void forget()} disabled={act.busy} small={false} />
          </div>
        )}
        <SaveStatus state={act.state} />
      </section>
    </div>
  );
}
