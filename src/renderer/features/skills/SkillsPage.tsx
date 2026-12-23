import { Blank } from '../../components/Blank';
import '../../styles/chat-extras.css';
import { useCallback, useEffect, useId, useState } from 'react';
import { t } from '../../i18n';
import { cx, type CxKey } from '../chat/strings';
import type { IpcClient } from '../../services/ipc';
import type { SkillSummary } from '../../types/ipc';
import { ConfirmButton, PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { LoadError, Loading, SaveStatus, useSaveState } from '../settings/ui';
import { EMPTY_FORM, PERMISSIONS, PLATFORMS, checkForm, displayDescription, errorText, formFromContent, sameForm, saveArgs, skillState, slugOf, toggled, type FormErrors, type SkillForm } from './logic';
import { useAlignedBlanks } from '../../hooks/useAlignedBlanks';
import { STARTER_SKILLS } from './starters';
import { onSkillDraft, takeSkillDraft } from './skillDraft';
import { InstallFromWeb } from './InstallFromWeb';
import { LearnSkills } from './LearnSkills';
import { sx } from './installStrings';
import '../../styles/polish-design-pages2.css';
import '../../styles/skills-install.css';

// Words come from features/chat/strings.ts until the shared tables carry these keys.
const s = (key: string, vars?: Record<string, string | number>) => cx(key as CxKey, vars);

/** Skills whose name or description hold every word typed (case ignored). */
export function searchSkills(skills: readonly SkillSummary[], query: string): SkillSummary[] {
  const words = query.toLowerCase().split(' ').filter(Boolean);
  if (!words.length) return [...skills];
  return skills.filter((k) => {
    const hay = `${k.name} ${k.description ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

type List = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'ready'; skills: SkillSummary[] };
/** What the editor shows: nothing, a new skill, or a stored one (by name). */
type Open = null | { kind: 'new'; start?: SkillForm } | { kind: 'skill'; name: string };

export function SkillsPage({ ipc, onClose }: { ipc: IpcClient; onClose: () => void }) {
  const [list, setList] = useState<List>({ kind: 'loading' });
  // Plan D4: a skill suggested after a task opens here as a new, unsaved skill.
  const [open, setOpen] = useState<Open>(() => {
    const draft = takeSkillDraft();
    return draft ? { kind: 'new', start: draft } : null;
  });
  const [rowError, setRowError] = useState('');
  const [query, setQuery] = useState('');
  const searchId = useId();
  // Saving reopens the editor on the saved skill, so the confirmation is kept here, outside it.
  const [notice, setNotice] = useState('');
  useAlignedBlanks('nx-skills');
  const show = (next: Open) => {
    setNotice('');
    setOpen(next);
  };

  const load = useCallback(async () => {
    const res = await ipc.invoke('skills-get-all');
    if (res && 'success' in res && res.success === true) setList({ kind: 'ready', skills: res.skills });
    else setList({ kind: 'error', text: errorText(res, t('skills.loadError')) });
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => onSkillDraft((start) => show({ kind: 'new', start })), []);

  const toggle = async (s: SkillSummary, enabled: boolean) => {
    setRowError('');
    const res = await ipc.invoke('skills-toggle', { name: s.name, enabled });
    if (!(res && 'success' in res && res.success)) setRowError(errorText(res, t(enabled ? 'skills.turnOnError' : 'skills.turnOffError', { name: s.name })));
    await load();
  };

  const openFolder = async () => {
    const res = await ipc.invoke('skills-open-folder', {});
    if (!(res && 'success' in res && res.success)) setRowError(errorText(res, t('skills.folderError')));
  };

  return (
    <PageShell
      id="nx-skills"
      title={t('nav.skills')}
      icon="skill"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="nx-btn nx-btn-ghost" onClick={() => void openFolder()} title={t('skills.folderHint')}>
            <Icon name="folder" size={16} /> {t('skills.folder')}
          </button>
          <button type="button" className="nx-btn nx-btn-primary nx-btn-small" onClick={() => show({ kind: 'new' })}>
            <Icon name="plus" size={14} /> {t('skills.new')}
          </button>
        </>
      }
    >
      <div className="nx-page-body nx-skills">
        <section className="nx-skills-list" aria-label={t('skills.yours')}>
          <p className="nx-set-intro">{t('skills.intro')}</p>
          {list.kind === 'loading' && <Loading what={t('load.skills')} />}
          {list.kind === 'error' && <LoadError text={list.text} onRetry={() => void load()} />}
          {rowError && <p className="nx-set-hint" data-kind="error" role="alert">{rowError}</p>}
          {list.kind === 'ready' && !list.skills.length && <Blank icon="skill" compact>{t('skills.empty')}</Blank>}
          {list.kind === 'ready' && list.skills.length > 0 && (
            <div className="nx-skill-search">
              <label htmlFor={searchId} className="nx-visually-hidden">
                {s('skills.search')}
              </label>
              <input id={searchId} type="search" className="nx-input" value={query} placeholder={s('skills.search')} onChange={(e) => setQuery(e.target.value)} />
            </div>
          )}
          {list.kind === 'ready' && list.skills.length > 0 && !searchSkills(list.skills, query).length && <p className="nx-set-hint" role="status">{s('skills.noMatch')}</p>}
          {list.kind === 'ready' && searchSkills(list.skills, query).length > 0 && (
            <ul className="nx-skill-rows">
              {searchSkills(list.skills, query).map((k) => (
                <SkillRow key={k.name} skill={k} current={open?.kind === 'skill' && open.name === k.name} onOpen={() => show({ kind: 'skill', name: k.name })} onToggle={(on) => void toggle(k, on)} />
              ))}
            </ul>
          )}
          {list.kind === 'ready' && <StarterSkills have={list.skills} onAdd={(start) => show({ kind: 'new', start })} />}
          {/* Plan R14: install from the web (off by default) and learning from finished tasks (off by default). */}
          <div className="nx-skill-web">
            <InstallFromWeb
              ipc={ipc}
              onInstalled={(name) => {
                void load();
                setOpen({ kind: 'skill', name });
                setNotice(sx('sk.web.installed', { name }));
              }}
            />
            <LearnSkills ipc={ipc} onOpen={(start) => show({ kind: 'new', start })} />
          </div>
        </section>
        <section className="nx-skills-editor" aria-label={t('skills.editor')}>
          {notice && (
            <p className="nx-set-status" data-kind="saved" role="status">
              {notice}
            </p>
          )}
          {open == null ? (
            <Blank icon="skill">{t('skills.pick')}</Blank>
          ) : (
            <SkillEditor
              key={open.kind === 'new' ? `new:${open.start?.name ?? ''}` : open.name}
              ipc={ipc}
              name={open.kind === 'skill' ? open.name : null}
              start={open.kind === 'new' ? open.start : undefined}
              onSaved={(name) => {
                void load();
                setOpen({ kind: 'skill', name });
                setNotice(t('skills.saved', { name }));
              }}
              onDeleted={(name) => {
                setOpen(null);
                setNotice(t('skills.deleted', { name }));
                void load();
              }}
              onCancel={() => show(null)}
            />
          )}
        </section>
      </div>
    </PageShell>
  );
}

function SkillRow({ skill, current, onOpen, onToggle }: { skill: SkillSummary; current: boolean; onOpen: () => void; onToggle: (on: boolean) => void }) {
  const state = skillState(skill);
  return (
    <li className="nx-skill-row" aria-current={current ? 'true' : undefined}>
      <button type="button" className="nx-skill-open" onClick={onOpen}>
        <span className="nx-skill-name">{skill.name}</span>
        <span className="nx-skill-desc">{displayDescription(skill.description) || t('skills.noDescription')}</span>
        <span className="nx-mem-meta">
          <span className="nx-badge" data-tone={state.tone}>
            {state.label}
          </span>
          {skill.version && skill.version !== '0.0.0' && (
            <span className="nx-badge" data-tone="plain">
              v{skill.version}
            </span>
          )}
          {skill.origin?.kind === 'web' && (
            <span className="nx-badge" data-tone="warn" title={sx('sk.web.badgeHint', { url: skill.origin.url })}>
              {sx('sk.web.badge')}
            </span>
          )}
          {skill.needsConfirmation && (
            <span className="nx-badge" data-tone="warn" title={t('skills.powerfulHint')}>
              {t('skills.powerful')}
            </span>
          )}
          {(skill.permissions?.length ?? 0) > 0 && (
            <span className="nx-badge" data-tone="plain">
              {skill.permissions!.length === 1 ? t('skills.onePermission') : t('skills.permissions', { count: skill.permissions!.length })}
            </span>
          )}
          {(skill.warnings?.length ?? 0) > 0 && (
            <span className="nx-badge" data-tone="warn">
              {skill.warnings!.length === 1 ? t('skills.oneWarning') : t('skills.warnings', { count: skill.warnings!.length })}
            </span>
          )}
        </span>
      </button>
      <label className="nx-switch nx-skill-switch" title={skill.enabled ? t('skills.turnOff') : t('skills.turnOn')}>
        <input type="checkbox" checked={skill.enabled} onChange={(e) => onToggle(e.target.checked)} aria-label={t('skills.onLabel', { name: skill.name })} />
        <span className="nx-switch-track" aria-hidden="true" />
      </label>
    </li>
  );
}

/** Plan D9: the shipped starter skills the user does not have yet, each opened in the editor to add. */
function StarterSkills({ have, onAdd }: { have: readonly SkillSummary[]; onAdd: (start: SkillForm) => void }) {
  const missing = STARTER_SKILLS.filter((k) => !have.some((h) => h.name === k.name));
  if (!missing.length) return null;
  return (
    <div className="nx-skill-starters">
      <h3 className="nx-set-label">{t('skills.starters')}</h3>
      <p className="nx-set-hint">{t('skills.startersHint')}</p>
      <ul className="nx-skill-rows">
        {missing.map((k) => (
          <li key={k.name} className="nx-skill-row">
            <span className="nx-skill-open nx-skill-starter">
              <span className="nx-skill-name">{k.name}</span>
              <span className="nx-skill-desc">{k.description}</span>
            </span>
            <button type="button" className="nx-btn nx-btn-small" onClick={() => onAdd(k)} aria-label={t('skills.starterAddName', { name: k.name })}>
              <Icon name="plus" size={12} /> {t('skills.starterAdd')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SkillEditor({ ipc, name, start, onSaved, onDeleted, onCancel }: { ipc: IpcClient; name: string | null; start?: SkillForm; onSaved: (name: string) => void; onDeleted: (name: string) => void; onCancel: () => void }) {
  const [loaded, setLoaded] = useState<{ form: SkillForm; problems: string[]; warnings: string[]; hasPrevious?: boolean } | null>(name ? null : { form: EMPTY_FORM, problems: [], warnings: [] });
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState<SkillForm>(start ?? EMPTY_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const save = useSaveState();
  const ids = useId();

  const load = useCallback(async () => {
    if (!name) return;
    const res = await ipc.invoke('skills-load-content', { name });
    if (res && 'success' in res && res.success === true) {
      const f = formFromContent(res);
      setLoaded({ form: f, problems: res.problems || [], warnings: res.warnings || [], hasPrevious: res.hasPrevious === true });
      setForm(f);
      setLoadError('');
    } else setLoadError(errorText(res, t('skills.openError')));
  }, [ipc, name]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError) return <LoadError text={loadError} onRetry={() => void load()} />;
  if (!loaded) return <Loading what={t('load.skill')} />;

  const set = <K extends keyof SkillForm>(key: K, value: SkillForm[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };
  const dirty = !sameForm(form, loaded.form);
  const slug = slugOf(form.name);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const found = checkForm(form);
    setErrors(found);
    if (Object.keys(found).length) return save.failed(t('skills.fixFields'));
    save.saving();
    const res = await ipc.invoke('skills-save', saveArgs(form, name));
    if (res && 'success' in res && res.success === true) {
      const savedAs = res.folderName || res.skill?.name || slug;
      // Same name: the editor stays, so read the skill again (its problems and what counts as changed).
      if (savedAs === name) await load();
      save.reset();
      onSaved(savedAs);
    } else if (res && 'cancelled' in res && res.cancelled) save.failed(t('skills.cancelled'));
    else save.failed(errorText(res, t('common.notSavedPlain')));
  };

  // Plan D4: put the previous version back (confirmed in Jarvis's own window, like a save).
  const undo = async () => {
    if (!name) return;
    save.saving();
    const res = await ipc.invoke('skills-undo', { name });
    if (res && 'success' in res && res.success === true) {
      await load();
      save.saved(t('skills.undone'));
    } else if (res && 'cancelled' in res && res.cancelled) save.failed(t('skills.cancelled'));
    else save.failed(errorText(res, t('skills.undoError')));
  };

  const remove = async () => {
    if (!name) return;
    save.saving();
    const res = await ipc.invoke('skills-delete', { name });
    if (res && 'success' in res && res.success === true) onDeleted(name);
    else save.failed(errorText(res, t('pastChat.deleteError')));
  };

  const field = (key: keyof SkillForm) => ({ id: `${ids}-${key}`, 'aria-invalid': errors[key] ? true : undefined, 'aria-describedby': errors[key] ? `${ids}-${key}-err` : undefined });
  const err = (key: keyof SkillForm) =>
    errors[key] ? (
      <p id={`${ids}-${key}-err`} className="nx-set-hint" data-kind="error">
        {errors[key]}
      </p>
    ) : null;

  return (
    <form className="nx-skill-form" onSubmit={(e) => void submit(e)} noValidate>
      <h3 className="nx-set-section-title">{name ? t('skills.edit', { name }) : t('skills.new')}</h3>
      {loaded.problems.length > 0 && (
        <div className="nx-skill-notes" data-kind="bad" role="alert">
          <h4 className="nx-micro">{t('skills.needsFix')}</h4>
          <ul>
            {loaded.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      {loaded.warnings.length > 0 && (
        <div className="nx-skill-notes" data-kind="warn">
          <h4 className="nx-micro">{t('skills.warningsTitle')}</h4>
          <ul>
            {loaded.warnings.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="nx-skill-grid">
        <div className="nx-field">
          <label className="nx-set-label" htmlFor={`${ids}-name`}>
            {t('character.name')}
          </label>
          <input {...field('name')} className="nx-input" value={form.name} maxLength={80} onChange={(e) => set('name', e.target.value)} placeholder="weekly-report" spellCheck={false} />
          {err('name') || <p className="nx-set-hint">{slug ? t('skills.savedAs', { slug }) : t('skills.slugHint')}</p>}
        </div>
        <div className="nx-field">
          <label className="nx-set-label" htmlFor={`${ids}-version`}>
            {t('skills.version')}
          </label>
          <input {...field('version')} className="nx-input" value={form.version} maxLength={40} onChange={(e) => set('version', e.target.value)} placeholder="1.0.0" spellCheck={false} />
          {err('version')}
        </div>
      </div>

      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-description`}>
          {t('skills.description')}
        </label>
        <input {...field('description')} className="nx-input" value={form.description} maxLength={1024} onChange={(e) => set('description', e.target.value)} placeholder={t('skills.descriptionPlaceholder')} />
        {err('description')}
      </div>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-whenToUse`}>
          {t('skills.whenToUse')} <span className="nx-optional">{t('common.optional')}</span>
        </label>
        <input {...field('whenToUse')} className="nx-input" value={form.whenToUse} maxLength={1024} onChange={(e) => set('whenToUse', e.target.value)} placeholder={t('skills.whenPlaceholder')} />
      </div>
      <div className="nx-field">
        <label className="nx-set-label" htmlFor={`${ids}-content`}>
          {t('skills.instructions')}
        </label>
        <textarea {...field('content')} className="nx-input nx-textarea nx-skill-body" rows={12} value={form.content} onChange={(e) => set('content', e.target.value)} placeholder={t('skills.instructionsPlaceholder')} spellCheck={false} />
        {err('content')}
      </div>

      <fieldset className="nx-skill-fieldset">
        <legend className="nx-set-label">{t('skills.mayDo')}</legend>
        <div className="nx-skill-checks">
          {PERMISSIONS.map((p) => (
            <label key={p.id} className="nx-check" data-risky={p.risky ? 'true' : undefined}>
              <input type="checkbox" checked={form.permissions.includes(p.id)} onChange={(e) => set('permissions', toggled(form.permissions, p.id, e.target.checked))} />
              <span>
                {p.label}
                {p.risky && <em> · {t('skills.powerfulLower')}</em>}
              </span>
            </label>
          ))}
        </div>
        <p className="nx-set-hint">{t('skills.permHint')}</p>
      </fieldset>

      <div className="nx-skill-grid">
        <fieldset className="nx-skill-fieldset">
          <legend className="nx-set-label">{t('skills.worksOn')}</legend>
          <div className="nx-skill-checks nx-skill-checks-row">
            {PLATFORMS.map((p) => (
              <label key={p.id} className="nx-check">
                <input type="checkbox" checked={form.platforms.includes(p.id)} onChange={(e) => set('platforms', toggled(form.platforms, p.id, e.target.checked))} />
                <span>{p.label}</span>
              </label>
            ))}
          </div>
          <p className="nx-set-hint">{t('skills.everySystem')}</p>
        </fieldset>
        <div className="nx-field">
          <label className="nx-set-label" htmlFor={`${ids}-minApp`}>
            {t('skills.needsVersion')} <span className="nx-optional">{t('common.optional')}</span>
          </label>
          <input {...field('minApp')} className="nx-input" value={form.minApp} maxLength={40} onChange={(e) => set('minApp', e.target.value)} placeholder="1.0.0" spellCheck={false} />
          {err('minApp')}
        </div>
      </div>

      <div className="nx-set-actions nx-skill-actions">
        <button type="submit" className="nx-btn nx-btn-primary" disabled={save.busy || (!dirty && !!name)}>
          {t('skills.saveDots')}
        </button>
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onCancel}>
          {dirty ? t('common.discard') : t('common.close')}
        </button>
        {name && loaded.hasPrevious && !dirty && (
          <button type="button" className="nx-btn nx-btn-ghost" onClick={() => void undo()} disabled={save.busy} title={t('skills.undoHint')}>
            <Icon name="refresh" size={14} /> {t('skills.undo')}
          </button>
        )}
        {name && <ConfirmButton small={false} label={<><Icon name="trash" size={14} /> {t('common.delete')}</>} question={t('skills.deleteQ', { name })} yes={t('common.delete')} disabled={save.busy} onConfirm={() => void remove()} />}
      </div>
      <p className="nx-set-hint">{t('skills.saveHint')}</p>
      <SaveStatus state={save.state} />
    </form>
  );
}
