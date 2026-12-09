import { useId, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { ConfigPatch } from '../../types/ipc';
import { Group, SaveStatus, useSaveState } from '../settings/ui';
import { errorText } from '../settings/logic';
import { issueBadge, issueFor, issueHelp } from '../settings/providerCheck';
import type { VoiceConfigApi } from '../settings/useVoiceConfig';
import { imagesText } from './strings';
import '../../styles/images.css';

/** One picture model as the engine lists it (jarvis_voice/model_catalog.py image_choices). */
export interface PictureModel {
  id: string;
  label: string;
  note: string;
  /** Offered on the user's Gemini key (from Google's own list). */
  offered: boolean;
}

/** The same shape the main process accepts (voice-beta-manager IMAGE_MODEL_ID). */
export const PICTURE_MODEL_ID = /^[a-z0-9][a-z0-9._-]{1,79}$/;

const short = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The `images` rows of a voice-beta:check-provider answer for Gemini; null when it failed. */
export function parsePictureModels(raw: unknown): { ok: true; models: PictureModel[] } | { ok: false; code: string } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { ok?: unknown; code?: unknown; images?: unknown };
  if (r.ok !== true) return { ok: false, code: short(r.code, 60) || 'failed' };
  const models: PictureModel[] = [];
  for (const item of Array.isArray(r.images) ? r.images : []) {
    const row = (item && typeof item === 'object' ? item : {}) as { id?: unknown; label?: unknown; note?: unknown; offered?: unknown };
    const id = typeof row.id === 'string' ? row.id : '';
    if (!PICTURE_MODEL_ID.test(id) || models.some((m) => m.id === id)) continue;
    models.push({ id, label: short(row.label, 80) || id, note: short(row.note, 80), offered: row.offered === true });
  }
  return { ok: true, models };
}

type Load = { kind: 'idle' } | { kind: 'loading' } | { kind: 'done'; models: PictureModel[] } | { kind: 'error'; text: string };
type LooseInvoke = (channel: string, args?: unknown) => Promise<unknown>;

/**
 * Settings → AI brain → Pictures (feature B6): what pictures need and send, and which picture
 * model draws them. The list comes from the engine's catalogue (model_catalog.py) marked with
 * what the user's own Gemini key offers; it is read only when asked (one model list from Google,
 * no picture quota). '' = the catalogue's default. Without an own Gemini key: "Not connected".
 */
export function PicturesGroup({ ipc, voice }: { ipc: IpcClient; voice: VoiceConfigApi }) {
  const config = voice.config;
  const [load, setLoad] = useState<Load>({ kind: 'idle' });
  const [other, setOther] = useState('');
  const save = useSaveState();
  const name = useId();
  if (!config) return null;

  const chosen = String((config as unknown as { imageModel?: unknown }).imageModel ?? '');
  const hasKey = config.keys?.gemini?.set === true;
  const custom = config.mode === 'custom';

  const choose = async (model: string) => {
    if (model && !PICTURE_MODEL_ID.test(model)) {
      save.failed(imagesText('images.set.bad'));
      return;
    }
    save.saving();
    const result = await voice.save({ imageModel: model } as unknown as ConfigPatch);
    if (result && result.ok === true) save.saved(imagesText('images.set.saved'));
    else save.failed(errorText(result));
  };

  const loadModels = async () => {
    setLoad({ kind: 'loading' });
    const raw = await (ipc.invoke as unknown as LooseInvoke)('voice-beta:check-provider', { provider: 'gemini' }).catch(() => ({ ok: false, code: 'failed' }));
    const parsed = parsePictureModels(raw);
    if (parsed.ok) setLoad({ kind: 'done', models: parsed.models });
    else {
      const issue = issueFor(parsed.code);
      setLoad({ kind: 'error', text: imagesText('images.set.loadFailed', { why: `${issueBadge(issue)}. ${issueHelp(issue)}` }) });
    }
  };

  if (!custom || !hasKey) {
    return (
      <Group title={imagesText('images.set.title')} hint={imagesText('images.set.intro')}>
        <p className="nx-set-hint" data-testid="pictures-off">
          {!custom ? imagesText('images.set.cloud') : imagesText('images.set.noKey')}
        </p>
      </Group>
    );
  }

  const models = load.kind === 'done' ? load.models : [];
  const rows = chosen && !models.some((m) => m.id === chosen) && load.kind === 'done' ? [{ id: chosen, label: chosen, note: '', offered: false }, ...models] : models;
  return (
    <Group title={imagesText('images.set.title')} hint={imagesText('images.set.intro')}>
      <p className="nx-set-label">{imagesText('images.set.model')}</p>
      <p className="nx-set-hint" data-testid="pictures-current">
        {imagesText('images.set.current', { model: chosen || imagesText('images.set.default') })}
      </p>
      {load.kind !== 'done' && (
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void loadModels()} disabled={load.kind === 'loading' || save.busy}>
          {imagesText('images.set.load')}
        </button>
      )}
      {load.kind === 'loading' && (
        <p className="nx-set-hint" role="status">
          <span className="nx-spinner" aria-hidden="true" /> {imagesText('images.set.loading')}
        </p>
      )}
      {load.kind === 'error' && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {load.text}
        </p>
      )}
      {load.kind === 'done' && (
        <fieldset className="nx-img-models" disabled={save.busy}>
          <legend className="nx-set-label">{imagesText('images.set.model')}</legend>
          <label className="nx-img-model">
            <input type="radio" name={name} checked={chosen === ''} onChange={() => void choose('')} />
            <span>{imagesText('images.set.default')}</span>
            <span className="nx-img-model-note">{imagesText('images.set.defaultHint')}</span>
          </label>
          {rows.map((m) => (
            <label key={m.id} className="nx-img-model">
              <input type="radio" name={name} checked={chosen === m.id} onChange={() => void choose(m.id)} />
              <span>{m.label}</span>
              {m.note && <span className="nx-img-model-note">{m.note}</span>}
              {!m.offered && <span className="nx-img-model-off">{imagesText('images.set.notOffered')}</span>}
            </label>
          ))}
          {!models.some((m) => m.offered) && <p className="nx-set-hint">{imagesText('images.set.none')}</p>}
        </fieldset>
      )}
      <div className="nx-img-other">
        <label className="nx-set-label" htmlFor={`${name}-other`}>
          {imagesText('images.set.other')}
        </label>
        <input
          id={`${name}-other`}
          className="nx-input"
          value={other}
          onChange={(e) => setOther(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          maxLength={80}
        />
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void choose(other.trim().toLowerCase())} disabled={!other.trim() || save.busy}>
          {imagesText('images.set.use')}
        </button>
      </div>
      <p className="nx-set-hint">{imagesText('images.set.otherHint')}</p>
      <SaveStatus state={save.state} />
    </Group>
  );
}
