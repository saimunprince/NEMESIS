import { useId, useRef, useState } from 'react';
import { t } from '../../i18n';
import { Group, Segmented, Toggle } from '../settings/ui';
import { BUILT_INS, CHARACTER_TOOLS, COMPANION_ID, MAX_AWARENESS, MAX_NAME, MAX_PROMPT, customProblem, type CharacterTool, type CustomInput, type Gender, type Store } from '../../services/persona';
import { problemText, tc } from './strings';

/** What a good prompt holds (the classic interface's five tips). */
const TIPS = ['Who', 'Tone', 'Behavior', 'Language', 'Accent'] as const;

/**
 * The form for an own character: a name, the voice, the personality, an optional awareness text,
 * the ready-made characters of that voice as templates, and tips.
 */
export function CharacterEditor({ initial, storage, busy, onSave, onCancel }: { initial: CustomInput; storage?: Store | null; busy: boolean; onSave: (input: CustomInput, use: boolean) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<CustomInput>(initial);
  const [tried, setTried] = useState(false);
  const ids = useId();
  const set = (patch: Partial<CustomInput>) => setDraft((d) => ({ ...d, ...patch }));
  const problem = customProblem(draft, storage);
  // The Companion is this interface's own and has no awareness text: the nine shared ones are the templates.
  const templates = BUILT_INS.filter((b) => b.gender === draft.gender && b.id !== COMPANION_ID);

  // A problem with one field is said under that field, which is marked; the rest by the buttons.
  const shown = tried ? problem : '';
  const at: 'name' | 'prompt' | '' = shown === 'name' || shown === 'duplicate' ? 'name' : shown === 'prompt' ? 'prompt' : '';
  const nameRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const invalid = (field: 'name' | 'prompt') => (at === field ? { 'aria-invalid': true, 'aria-describedby': `${ids}-${field}-err` } : {});
  const fieldError = (field: 'name' | 'prompt') =>
    at === field && shown ? (
      <p id={`${ids}-${field}-err`} className="nx-set-hint" data-kind="error" role="alert">
        {problemText(shown)}
      </p>
    ) : null;

  const submit = (use: boolean) => {
    setTried(true);
    if (!problem) onSave(draft, use);
    else if (problem === 'name' || problem === 'duplicate') nameRef.current?.focus();
    else if (problem === 'prompt') promptRef.current?.focus();
  };

  return (
    <div className="nx-chr-editor">
      <button type="button" className="nx-btn nx-btn-ghost nx-chr-back" onClick={onCancel} disabled={busy}>
        {tc('char.back')}
      </button>
      <h3 className="nx-chr-name">{draft.id ? tc('char.editTitle', { name: initial.name }) : tc('char.newTitle')}</h3>

      <div className="nx-chr-form">
        <div className="nx-chr-form-main">
          <div className="nx-field">
            <label className="nx-set-label" htmlFor={`${ids}-name`}>
              {t('character.name')}
            </label>
            <input id={`${ids}-name`} ref={nameRef} {...invalid('name')} className="nx-input nx-chr-short" data-autofocus value={draft.name} maxLength={MAX_NAME} onChange={(e) => set({ name: e.target.value })} placeholder={tc('char.placeholderName')} />
            {fieldError('name')}
          </div>

          <Segmented<Gender>
            label={tc('char.voice')}
            value={draft.gender}
            choices={[
              { value: 'female', label: t('character.femaleVoice') },
              { value: 'male', label: t('character.maleVoice') },
            ]}
            onChange={(gender) => set({ gender })}
          />

          <div className="nx-field">
            <label className="nx-set-label" htmlFor={`${ids}-prompt`}>
              {tc('char.prompt')}
            </label>
            <textarea id={`${ids}-prompt`} ref={promptRef} {...invalid('prompt')} className="nx-input nx-textarea" rows={9} value={draft.prompt} maxLength={MAX_PROMPT} onChange={(e) => set({ prompt: e.target.value })} placeholder={tc('char.promptPlaceholder')} />
            <p className="nx-set-hint nx-chr-count">
              {draft.prompt.length}/{MAX_PROMPT}
            </p>
            {fieldError('prompt')}
            <p className="nx-set-hint">{tc('char.promptNote')}</p>
          </div>

          <div className="nx-field">
            <label className="nx-set-label" htmlFor={`${ids}-aware`}>
              {tc('char.awareness')} · {tc('char.optional')}
            </label>
            <textarea id={`${ids}-aware`} className="nx-input nx-textarea" rows={5} value={draft.awareness ?? ''} maxLength={MAX_AWARENESS} onChange={(e) => set({ awareness: e.target.value })} placeholder={tc('char.awarenessPlaceholder')} />
            <p className="nx-set-hint nx-chr-count">
              {(draft.awareness ?? '').length}/{MAX_AWARENESS}
            </p>
            <p className="nx-set-hint">{tc('char.awarenessHint')}</p>
          </div>
        </div>

        <div className="nx-chr-form-side">
          <Group title={tc('char.toolsTitle')} hint={tc('char.toolsHint')}>
            <Toggle label={tc('char.toolsLimit')} checked={draft.tools !== undefined} onChange={(on) => set({ tools: on ? [...CHARACTER_TOOLS] : undefined })} />
            {draft.tools !== undefined && (
              <div className="nx-chr-tools" role="group" aria-label={tc('char.toolsTitle')}>
                {CHARACTER_TOOLS.map((tool) => {
                  const on = draft.tools?.includes(tool) ?? false;
                  const toggle = () => {
                    const now = (draft.tools ?? []).filter((x): x is CharacterTool => x !== 'none' && x !== tool);
                    set({ tools: on ? now : [...now, tool] });
                  };
                  return (
                    <label key={tool} className="nx-chr-tool">
                      <input type="checkbox" checked={on} onChange={toggle} />
                      <span>{tc(`char.tool.${tool}`)}</span>
                    </label>
                  );
                })}
                {!draft.tools?.some((x) => x !== 'none') && <p className="nx-set-hint">{tc('char.toolsNone')}</p>}
              </div>
            )}
          </Group>
          <Group title={tc('char.templates')} hint={tc('char.templatesHint')}>
            <div className="nx-chr-picks">
              {templates.map((b) => (
                <button key={b.id} type="button" className="nx-chr-pick" data-on={draft.basedOn === b.id ? 'true' : undefined} aria-pressed={draft.basedOn === b.id} onClick={() => set({ prompt: b.prompt, awareness: b.awareness ?? '', basedOn: b.id })}>
                  {b.name}
                </button>
              ))}
            </div>
          </Group>
          <Group title={tc('char.tips')} hint={tc('char.tipShort')}>
            <dl className="nx-chr-tips">
              {TIPS.map((tip) => (
                <div key={tip}>
                  <dt>{tc(`char.tip${tip}`)}</dt>
                  <dd>{tc(`char.tip${tip}Text`)}</dd>
                </div>
              ))}
            </dl>
          </Group>
        </div>
      </div>

      {shown && !at && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {problemText(shown)}
        </p>
      )}
      <div className="nx-set-actions">
        <button type="button" className="nx-btn nx-btn-primary" onClick={() => submit(true)} disabled={busy}>
          {tc('char.saveUse')}
        </button>
        <button type="button" className="nx-btn" onClick={() => submit(false)} disabled={busy}>
          {t('common.save')}
        </button>
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onCancel} disabled={busy}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
