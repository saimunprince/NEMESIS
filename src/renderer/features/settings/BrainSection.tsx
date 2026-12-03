import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { brainLabel, brainPatch, cleanLadder, cleanServerUrl, errorText, mainChoices, MAX_LADDER, moveItem, savedNote, spareChoices } from './logic';
import { Group, LoadError, Loading, SaveStatus, Section, useSaveState } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';

interface Props {
  ipc: IpcClient;
  voice: VoiceConfigApi;
  conversationLive: boolean;
}

type Check = { kind: 'idle' } | { kind: 'checking' } | { kind: 'ok'; text: string } | { kind: 'error'; text: string };

/** The AI brain: main provider, the owner's Ollama server and model, and the "if it fails, try next" ladder. */
export function BrainSection({ ipc, voice, conversationLive }: Props) {
  const config = voice.config;
  const [main, setMain] = useState('');
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [ladder, setLadder] = useState<string[]>([]);
  const [spare, setSpare] = useState('');
  const [check, setCheck] = useState<Check>({ kind: 'idle' });
  const [dirty, setDirty] = useState(false);
  const save = useSaveState();

  // Fill the form from what is saved (again after every save, and when nothing is being edited).
  useEffect(() => {
    if (!config || dirty) return;
    setMain(config.provider || '');
    setUrl(config.ollama?.url || '');
    const saved = config.models?.ollama || '';
    setModel(saved);
    setModels((list) => (saved && !list.includes(saved) ? [saved, ...list] : list));
    setLadder(cleanLadder(config.fallback ?? [], config.provider || ''));
  }, [config, dirty]);

  if (!config) {
    return (
      <Section id="nx-set-brain" title="AI brain">
        {voice.error ? <LoadError text={voice.error} onRetry={() => void voice.reload()} /> : <Loading what="the AI brain" />}
      </Section>
    );
  }

  const cleanedUrl = cleanServerUrl(url) || '';
  const choices = mainChoices(config, cleanedUrl);
  const spares = spareChoices(config, main, ladder, cleanedUrl);
  const usesOllama = main === 'ollama' || ladder.includes('ollama');
  const edit = () => {
    setDirty(true);
    save.reset();
  };

  const runCheck = async () => {
    const cleaned = cleanServerUrl(url);
    if (cleaned === null) {
      setCheck({ kind: 'error', text: 'That is not a plain server address (like http://192.168.1.20:11434).' });
      return;
    }
    setCheck({ kind: 'checking' });
    const result = await ipc.invoke('voice-beta:ollama-models', { url: cleaned });
    if (!result.ok) {
      setCheck({ kind: 'error', text: errorText(result) });
      return;
    }
    setModels(result.models);
    if (!result.models.includes(model) && result.models[0]) {
      setModel(result.models[0]);
      edit();
    }
    setCheck({ kind: 'ok', text: result.models.length ? `Found ${result.models.length} model${result.models.length === 1 ? '' : 's'} on that server.` : 'The server answered but has no chat models.' });
  };

  const onSave = async () => {
    const built = brainPatch({ main, url, model, ladder });
    if ('error' in built) {
      save.failed(built.error);
      return;
    }
    save.saving();
    const result = await voice.save(built.patch);
    if (result.ok) {
      setDirty(false);
      save.saved(savedNote(conversationLive));
    } else save.failed(errorText(result));
  };

  return (
    <Section id="nx-set-brain" title="AI brain" intro="Which brain answers, and which ones take over when it fails. Keys for the key-based brains are under AI keys.">
      <Group title="Main brain">
        <label className="nx-set-label" htmlFor="nx-brain-main">
          Main brain
        </label>
        <select
          id="nx-brain-main"
          className="nx-input"
          value={main}
          onChange={(e) => {
            setMain(e.target.value);
            setLadder((list) => list.filter((n) => n !== e.target.value));
            edit();
          }}
        >
          {choices.map((name) => (
            <option key={name} value={name}>
              {brainLabel(name)}
            </option>
          ))}
        </select>
        {config.mode === 'cloud' && <p className="nx-set-hint">Jarvis is set to the cloud account right now; saving here switches it to your own keys and server.</p>}
      </Group>

      <Group title="Ollama server" hint={usesOllama ? undefined : 'Only needed when Ollama is the main brain or a spare.'}>
        <label className="nx-set-label" htmlFor="nx-brain-url">
          Server address
        </label>
        <div className="nx-set-inline">
          <input
            id="nx-brain-url"
            className="nx-input"
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder="http://192.168.1.20:11434"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setCheck({ kind: 'idle' });
              edit();
            }}
          />
          <button type="button" className="nx-btn nx-btn-small" onClick={() => void runCheck()} disabled={check.kind === 'checking' || !url.trim()}>
            {check.kind === 'checking' ? 'Checking…' : 'Check'}
          </button>
        </div>
        <p className="nx-set-hint" role="status" aria-live="polite" data-kind={check.kind === 'error' ? 'error' : undefined}>
          {check.kind === 'ok' || check.kind === 'error' ? check.text : ''}
        </p>
        <label className="nx-set-label" htmlFor="nx-brain-model">
          Model
        </label>
        <select
          id="nx-brain-model"
          className="nx-input"
          value={model}
          onChange={(e) => {
            setModel(e.target.value);
            edit();
          }}
          disabled={!models.length}
        >
          {!models.length && <option value="">Press Check to list the models</option>}
          {models.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </Group>

      <Group title="If it fails, try next" hint={`Up to ${MAX_LADDER} spare brains, tried in this order.`}>
        {ladder.length === 0 && <p className="nx-set-empty">No spare brains.</p>}
        {ladder.length > 0 && (
          <ol className="nx-ladder" aria-label="Spare brains, in order">
            {ladder.map((name, i) => (
              <li key={name} className="nx-ladder-item">
                <span className="nx-micro nx-ladder-n">{i + 1}</span>
                <span className="nx-ladder-name">{brainLabel(name)}</span>
                <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => { setLadder(moveItem(ladder, i, -1)); edit(); }} disabled={i === 0} aria-label={`Move ${brainLabel(name)} up`}>
                  Up
                </button>
                <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => { setLadder(moveItem(ladder, i, 1)); edit(); }} disabled={i === ladder.length - 1} aria-label={`Move ${brainLabel(name)} down`}>
                  Down
                </button>
                <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => { setLadder(ladder.filter((n) => n !== name)); edit(); }} aria-label={`Remove ${brainLabel(name)}`}>
                  Remove
                </button>
              </li>
            ))}
          </ol>
        )}
        {ladder.length < MAX_LADDER && spares.length > 0 && (
          <div className="nx-set-inline">
            <label className="nx-visually-hidden" htmlFor="nx-brain-spare">
              Spare brain to add
            </label>
            <select id="nx-brain-spare" className="nx-input" value={spare || spares[0]} onChange={(e) => setSpare(e.target.value)}>
              {spares.map((name) => (
                <option key={name} value={name}>
                  {brainLabel(name)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="nx-btn nx-btn-small"
              onClick={() => {
                const pick = spares.includes(spare) ? spare : spares[0];
                setLadder(cleanLadder([...ladder, pick], main));
                setSpare('');
                edit();
              }}
            >
              Add
            </button>
          </div>
        )}
      </Group>

      <div className="nx-set-actions">
        <button type="button" className="nx-btn nx-btn-primary" onClick={() => void onSave()} disabled={save.busy || !main}>
          Save AI brain
        </button>
        {dirty && (
          <button type="button" className="nx-btn nx-btn-ghost" onClick={() => { setDirty(false); save.reset(); setCheck({ kind: 'idle' }); }}>
            Undo changes
          </button>
        )}
      </div>
      <SaveStatus state={save.state} />
    </Section>
  );
}
