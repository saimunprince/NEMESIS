import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { IdentityEffect, IdentityModality, IdentityProfileRaw, IdentityProfilesReply, IdentityReply, IdentityRole } from '../../types/ipc';
import { t } from '../../i18n';
import { Dialog } from '../../components/Dialog';
import { Select } from '../../components/Select';
import { Group, Loading, SaveStatus, Section, Segmented, Toggle, useSaveState } from '../settings/ui';
import { cleanPin, newPinProblem } from '../facelock/logic';
import { faceMeshAvailable } from '../../services/face/mesh';
import type { FaceEngine } from '../../services/face/engine';
import type { EnrolScan } from '../facelock/scan';
import { saveWatchSettings, useWatchSettings, WATCH_EVERY_CHOICES } from '../../services/identityWatch';
import type { recordVoiceSample } from '../../services/voiceSample';
import { useIdentity } from './useIdentity';
import { FaceEnrolDialog } from './FaceEnrolDialog';
import { VoiceEnrolDialog } from './VoiceEnrolDialog';
import { PersonMemory, type Says } from './PersonMemory';
import { EFFECTS, MODALITIES, ROLES, actionText, consentLine, effectText, granted, osProofLine, provenText, replyText, roleText, shownName, unknownFacesText, whoText, type IdentityStatus } from './logic';
import { pt, type PeopleKey } from './strings';
import '../../styles/people.css';

type Reply = (Partial<IdentityReply> & { code?: string }) | null | undefined;
/** Sends one request, shows how it went, and gives the answer back only when it worked. */
type Run = (call: () => Promise<IdentityReply>, done: string) => Promise<IdentityReply | null>;

function PinField({ id, label, value, onChange, length, autoFocus }: { id: string; label: string; value: string; onChange: (v: string) => void; length: number; autoFocus?: boolean }) {
  return (
    <label className="nx-field" htmlFor={id}>
      <span className="nx-set-label">{label}</span>
      <input id={id} className="nx-input nx-pin-input" type="password" inputMode="numeric" autoComplete="off" maxLength={length} value={value} autoFocus={autoFocus} onChange={(e) => onChange(cleanPin(e.target.value, length))} />
    </label>
  );
}

function TextField({ id, label, value, onChange, max, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; max: number; hint?: string }) {
  return (
    <>
      <label className="nx-field" htmlFor={id}>
        <span className="nx-set-label">{label}</span>
        <input id={id} className="nx-input" type="text" autoComplete="off" maxLength={max} value={value} aria-describedby={hint ? `${id}-h` : undefined} onChange={(e) => onChange(e.target.value)} />
      </label>
      {hint && (
        <p id={`${id}-h`} className="nx-set-hint">
          {hint}
        </p>
      )}
    </>
  );
}

/** Tests only: stand-ins for the camera's face reader, the guided scan and the microphone. */
interface Fakes {
  engine?: () => FaceEngine;
  scan?: () => EnrolScan;
  record?: typeof recordVoiceSample;
  random?: () => number;
}

/**
 * Settings → People: who uses this Jarvis, what each may do, and their consent, face scan, voice
 * recordings, PIN and memory. Everything shown comes from the main process (`identity:status`,
 * `identity:profiles`, `identity:event`), and every change is asked of it: this page decides
 * nothing. A change the main process refuses for want of a proof opens "Prove it is you".
 */
export function PeopleSection({ ipc, conversationLive = false, engine, scan, record, random }: { ipc: IpcClient; /** A conversation with Jarvis is open (its microphone may be on). */ conversationLive?: boolean } & Fakes) {
  const identity = useIdentity(ipc);
  const status = identity.status;
  const refresh = identity.refresh;
  const save = useSaveState();
  const [data, setData] = useState<IdentityProfilesReply | null>(null);
  const [proveOpen, setProveOpen] = useState(false);
  const [lead, setLead] = useState(0);
  const [openId, setOpenId] = useState('');
  const [adding, setAdding] = useState(false);
  /** The question "can the system's prompt be used?" is out. */
  const [osAsking, setOsAsking] = useState(false);
  /** The system's prompt was asked for and has not answered yet. */
  const [osWaiting, setOsWaiting] = useState(false);
  const osAsks = useRef(0);
  const here = useRef(true);
  const ids = useId();
  const enabled = status?.enabled === true;
  const osOffered = enabled && status?.osProof.supported === true;

  const load = useCallback(async () => {
    setData(await ipc.invoke('identity:profiles'));
  }, [ipc]);

  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  /**
   * Asks the system whether its own prompt can be used. Nothing is shown to the user by it. The
   * answer is part of the status afterwards, so that is read again and every line says the same.
   */
  const askOs = useCallback(async () => {
    osAsks.current += 1;
    setOsAsking(true);
    await ipc.invoke('identity:os-proof-status');
    await refresh();
    osAsks.current -= 1;
    if (here.current && osAsks.current === 0) setOsAsking(false);
  }, [ipc, refresh]);

  // Asked when this page opens with People on, and again each time the proof form opens: never on
  // a timer. Where the system has no such prompt there is nothing to ask.
  useEffect(() => {
    if (osOffered) void askOs();
  }, [osOffered, askOs]);
  useEffect(() => {
    if (osOffered && proveOpen) void askOs();
  }, [osOffered, proveOpen, askOs]);

  useEffect(() => {
    if (!enabled) {
      setData(null);
      return undefined;
    }
    void load();
    // Another window, the engine or a timer changed something: read the list again.
    return ipc.on('identity:event', (event) => {
      if (event.type === 'changed') void load();
    });
  }, [ipc, enabled, load]);

  // A refusal for want of a proof brings the user to the PIN box of "Prove it is you".
  useEffect(() => {
    if (!lead) return;
    const box = document.getElementById(`${ids}-prove-pin`);
    box?.scrollIntoView?.({ block: 'nearest' });
    box?.focus();
  }, [lead, ids]);

  if (!status)
    return (
      <Section id="nx-set-people" title={pt('people.title')}>
        <Loading what={pt('people.loading')} />
      </Section>
    );

  const needProof = () => {
    setProveOpen(true);
    setLead((n) => n + 1);
  };

  const refuse = (reply: Reply) => {
    // `pin_needed`: the proof that stands was made with the system's prompt, and this needs the PIN.
    if (reply?.reason === 'prove_first' || reply?.reason === 'pin_needed') needProof();
    save.failed(replyText(reply));
  };

  const run: Run = async (call, done) => {
    save.saving();
    const reply = await call();
    identity.apply(reply?.status);
    if (!reply || reply.ok !== true) {
      refuse(reply);
      return null;
    }
    save.saved(done);
    if (!reply.status || reply.status.enabled) void load();
    return reply;
  };

  /**
   * Has the main process show the system's own prompt. Nothing is sent with it: who is proved (the
   * owner) is never chosen here. The answer can take as long as the prompt stays open.
   */
  const proveOs = async (): Promise<boolean> => {
    if (osWaiting) return false;
    save.reset();
    setOsWaiting(true);
    const reply = await ipc.invoke('identity:prove-os');
    if (here.current) setOsWaiting(false);
    identity.apply(reply?.status);
    if (reply?.ok === true) {
      save.saved(pt('people.os.proved'));
      return true;
    }
    save.failed(replyText(reply, 'os'));
    // The main process forgot its "can be used" on this answer: ask the system again.
    if (reply?.reason === 'unavailable') void askOs();
    return false;
  };

  const says: Says = { busy: save.saving, done: save.saved, problem: save.failed, clear: save.reset };
  const profiles = data?.ok ? (data.profiles ?? []) : [];
  const os = status.osProof;

  return (
    <Section id="nx-set-people" title={pt('people.title')} intro={pt('people.intro')}>
      {!status.available ? (
        <Group>
          <p className="nx-set-hint">{pt('people.unavailable')}</p>
        </Group>
      ) : !status.enabled ? (
        !status.supported ? (
          <Group>
            <p className="nx-set-hint">{pt('people.unsupported')}</p>
          </Group>
        ) : (
          <TurnOn ipc={ipc} status={status} run={run} onProblem={save.failed} />
        )
      ) : (
        <>
          <Group hint={pt('people.proveHint')}>
            <NowLine status={status} />
            <div className="nx-row-buttons">
              <button type="button" className="nx-btn" aria-expanded={proveOpen} onClick={() => setProveOpen((v) => !v)}>
                {pt('people.prove')}
              </button>
              {status.state.authenticated && (
                <button type="button" className="nx-btn" onClick={() => void run(() => ipc.invoke('identity:end-proof'), pt('people.proofEnded'))}>
                  {pt('people.endProof')}
                </button>
              )}
            </div>
          </Group>
          {proveOpen && <Prove ipc={ipc} ids={ids} status={status} profiles={profiles} run={run} onDone={() => setProveOpen(false)} osAsking={osAsking} osWaiting={osWaiting} proveOs={proveOs} />}

          <Group title={pt('people.os.title')}>
            <p className="nx-set-current">
              <span className="nx-micro">{pt('people.os.here')}</span> {osProofLine(os, osAsking)}
            </p>
            {/* Where the system has no such prompt it cannot be switched on; an "on" left from before can still be switched off. */}
            <Toggle
              label={pt('people.os.switch')}
              checked={os.on}
              disabled={save.busy || (!os.supported && !os.on)}
              hint={pt('people.os.hint')}
              onChange={(on) => void run(() => ipc.invoke('identity:set-os-proof', { on }), on ? pt('people.os.turnedOn') : pt('people.os.turnedOff'))}
            />
          </Group>

          <Group>
            <Toggle
              label={pt('people.biometrics')}
              checked={status.biometrics}
              hint={pt('people.biometricsHint')}
              onChange={(on) => void run(() => ipc.invoke('identity:set-biometrics', { on }), on ? pt('people.bioOn') : pt('people.bioOff'))}
            />
            {status.biometrics && <WatchControls ids={ids} />}
          </Group>

          <Group title={pt('people.list')}>
            {data === null ? (
              <Loading what={pt('people.loading')} />
            ) : !data.ok ? (
              <p className="nx-set-hint" data-kind="error">
                {replyText(data)}
              </p>
            ) : profiles.length === 0 ? (
              <p className="nx-set-hint">{pt('people.none')}</p>
            ) : (
              <ul className="nx-people-list">
                {profiles.map((p) => (
                  <Person
                    key={p.id}
                    ipc={ipc}
                    profile={p}
                    status={status}
                    roles={data.roles ?? ROLES}
                    actions={data.actions ?? []}
                    effects={data.effects ?? EFFECTS}
                    open={openId === p.id}
                    onToggle={() => setOpenId((cur) => (cur === p.id ? '' : (p.id ?? '')))}
                    run={run}
                    says={says}
                    onProblem={save.failed}
                    onNeedProof={needProof}
                    onChanged={() => void load()}
                    live={conversationLive}
                    engine={engine}
                    scan={scan}
                    record={record}
                    random={random}
                  />
                ))}
              </ul>
            )}
            {data?.ok &&
              (adding ? (
                <PersonForm
                  title={pt('people.add')}
                  pinLength={status.pinLength}
                  roles={data.roles ?? ROLES}
                  onCancel={() => setAdding(false)}
                  onProblem={save.failed}
                  onSave={async (values) => {
                    if (await run(() => ipc.invoke('identity:profile-save', values), pt('people.saved'))) setAdding(false);
                  }}
                />
              ) : (
                <div className="nx-row-buttons">
                  <button type="button" className="nx-btn nx-btn-primary" onClick={() => { save.reset(); setAdding(true); }}>
                    {pt('people.add')}
                  </button>
                </div>
              ))}
          </Group>

          <Group title={pt('people.rules')} hint={pt('people.rulesHint')}>
            <Segmented
              label={pt('people.rulesLabel')}
              value={status.policyMode}
              choices={[
                { value: 'log', label: pt('people.rulesLog') },
                { value: 'enforce', label: pt('people.rulesEnforce') },
              ]}
              onChange={(mode) => void run(() => ipc.invoke('identity:set-policy-mode', { mode }), mode === 'enforce' ? pt('people.rulesEnforced') : pt('people.rulesLogged'))}
              disabled={save.busy}
            />
          </Group>

          <Group title={pt('people.mem.title')}>
            <Toggle
              label={pt('people.mem.switch')}
              checked={status.personMemory}
              disabled={save.busy}
              hint={pt('people.mem.hint')}
              onChange={(on) => void run(() => ipc.invoke('identity:set-person-memory', { on }), on ? pt('people.mem.turnedOn') : pt('people.mem.turnedOff'))}
            />
            {status.personMemory && data?.ok && <MemoryWho profiles={profiles} />}
          </Group>

          <Group hint={pt('people.turnOffHint')}>
            <div className="nx-row-buttons">
              <button type="button" className="nx-btn nx-btn-danger" onClick={() => void run(() => ipc.invoke('identity:set-enabled', { enabled: false }), pt('people.turnedOff'))}>
                {pt('people.turnOff')}
              </button>
            </div>
          </Group>
        </>
      )}
      <SaveStatus state={save.state} />
    </Section>
  );
}

/** With the switch on: who has agreed to a memory, because Jarvis uses no memory for anyone else, the owner included. */
function MemoryWho({ profiles }: { profiles: IdentityProfileRaw[] }) {
  const agreed = profiles.filter((p) => p.enabled !== false && granted(p, 'memory'));
  if (agreed.length === 0) return <p className="nx-set-hint">{pt('people.mem.whoNone')}</p>;
  const owner = profiles.find((p) => p.role === 'owner');
  return (
    <>
      <p className="nx-set-hint">{pt('people.mem.who', { list: agreed.map(shownName).join(', ') })}</p>
      {owner && !granted(owner, 'memory') && <p className="nx-set-hint">{pt('people.mem.ownerNotAgreed')}</p>}
    </>
  );
}

/** Who Jarvis is dealing with now: only what the main process last said. */
function NowLine({ status }: { status: IdentityStatus }) {
  const s = status.state;
  const parts = [whoText(s), roleText(s.role), pt(`people.st.${s.state}` as PeopleKey), provenText(s), unknownFacesText(s.unknownFaces)].filter(Boolean);
  return (
    <>
      <p className="nx-set-current" role="status">
        <span className="nx-micro">{pt('people.now')}</span> {parts.join(' · ')}
      </p>
      {s.conflict && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {pt('people.conflict')}
        </p>
      )}
    </>
  );
}

/** Off: what it is, and the form that turns it on (the first time this makes the owner). */
function TurnOn({ ipc, status, run, onProblem }: { ipc: IpcClient; status: IdentityStatus; run: Run; onProblem: (text: string) => void }) {
  const ids = useId();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const len = status.pinLength;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (status.hasOwner) {
      if (pin.length !== len) return onProblem(t('lock.pinDigits', { n: len }));
    } else {
      if (!name.trim()) return onProblem(pt('people.r.name_needed'));
      const problem = newPinProblem(pin, again, len);
      if (problem) return onProblem(problem);
    }
    const typed = pin;
    setPin('');
    setAgain('');
    await run(() => ipc.invoke('identity:set-enabled', status.hasOwner ? { enabled: true, pin: typed } : { enabled: true, ownerName: name.trim(), pin: typed }), pt('people.turnedOn'));
  };

  return (
    <>
      <Group>
        <p className="nx-set-current">
          <span className="nx-micro">{pt('people.state')}</span> {pt('people.off')}
        </p>
        <p className="nx-set-hint">{pt('people.offLead')}</p>
      </Group>
      <form className="nx-set-group nx-pin-form" onSubmit={(e) => void submit(e)}>
        <h4 className="nx-micro nx-set-group-title">{pt('people.turnOn')}</h4>
        {status.hasOwner ? (
          <>
            <p className="nx-set-hint">{pt('people.turnOnAgainHint')}</p>
            <PinField id={`${ids}-pin`} label={pt('people.ownerPin')} value={pin} onChange={setPin} length={len} />
          </>
        ) : (
          <>
            <TextField id={`${ids}-name`} label={pt('people.ownerName')} value={name} onChange={setName} max={60} />
            <PinField id={`${ids}-pin`} label={pt('people.pin', { n: len })} value={pin} onChange={setPin} length={len} />
            <PinField id={`${ids}-again`} label={pt('people.pinAgain')} value={again} onChange={setAgain} length={len} />
          </>
        )}
        <div className="nx-row-buttons">
          <button type="submit" className="nx-btn nx-btn-primary">
            {pt('people.turnOn')}
          </button>
        </div>
      </form>
    </>
  );
}

/**
 * "Prove it is you": choose a person, type their PIN. The PIN box is emptied as it is sent.
 * For the owner there is a second way when the owner switched it on and the system says it can be
 * used: the system's own prompt. It takes nothing from here, and while it is open no PIN is sent.
 */
function Prove({ ipc, ids, status, profiles, run, onDone, osAsking, osWaiting, proveOs }: { ipc: IpcClient; ids: string; status: IdentityStatus; profiles: IdentityProfileRaw[]; run: Run; onDone: () => void; osAsking: boolean; osWaiting: boolean; proveOs: () => Promise<boolean> }) {
  const able = profiles.filter((p) => p.enabled !== false && p.hasPin && p.id);
  const [who, setWho] = useState('');
  const [pin, setPin] = useState('');
  const chosen = able.find((p) => p.id === who) ?? able.find((p) => p.id === status.state.profileId) ?? able.find((p) => p.role === 'owner') ?? able[0];
  const os = status.osProof;
  // The system's prompt proves the holder of this computer account: for Jarvis that is the owner and nobody else.
  const osForThem = os.on && chosen?.role === 'owner';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chosen?.id || osWaiting) return;
    const typed = pin;
    setPin('');
    const profileId = chosen.id;
    if (await run(() => ipc.invoke('identity:authenticate', { profileId, pin: typed }), pt('people.proved'))) onDone();
  };

  const withSystemPrompt = async () => {
    setPin('');
    if (await proveOs()) onDone();
  };

  return (
    <form className="nx-set-group nx-pin-form" onSubmit={(e) => void submit(e)}>
      <h4 className="nx-micro nx-set-group-title">{pt('people.prove')}</h4>
      {able.length === 0 ? (
        <p className="nx-set-hint">{pt('people.proveNobody')}</p>
      ) : (
        <>
          <label className="nx-field" htmlFor={`${ids}-prove-who`}>
            <span className="nx-set-label">{pt('people.proveWho')}</span>
            <Select id={`${ids}-prove-who`} value={chosen?.id ?? ''} onChange={setWho} options={able.map((p) => ({ value: p.id ?? '', label: `${shownName(p)} · ${roleText(p.role)}` }))} />
          </label>
          <PinField id={`${ids}-prove-pin`} label={pt('people.provePin')} value={pin} onChange={setPin} length={status.pinLength} autoFocus />
          <div className="nx-row-buttons">
            <button type="submit" className="nx-btn nx-btn-primary" disabled={pin.length !== status.pinLength || osWaiting}>
              {pt('people.proveGo')}
            </button>
            {osForThem && os.available && (
              <button type="button" className="nx-btn" disabled={osWaiting} onClick={() => void withSystemPrompt()}>
                {pt('people.os.use')}
              </button>
            )}
            <button type="button" className="nx-btn nx-btn-ghost" onClick={onDone}>
              {t('common.cancel')}
            </button>
          </div>
          {osWaiting ? (
            <p className="nx-set-hint" role="status">
              {pt('people.os.waiting')}
            </p>
          ) : (
            // Switched on, but the system does not say it can be used: say why there is no second button.
            osForThem && !os.available && <p className="nx-set-hint">{osProofLine(os, osAsking)}</p>
          )}
        </>
      )}
    </form>
  );
}

/** The user's own camera switch for "who is here" (kept in this browser profile, off by default). */
function WatchControls({ ids }: { ids: string }) {
  const settings = useWatchSettings();
  if (!faceMeshAvailable()) return <p className="nx-set-hint">{pt('people.watchNoReader')}</p>;
  return (
    <>
      <Toggle label={pt('people.watch')} checked={settings.camera} hint={pt('people.watchHint')} onChange={(camera) => saveWatchSettings({ camera })} />
      {settings.camera && (
        <label className="nx-field" htmlFor={`${ids}-every`}>
          <span className="nx-set-label">{pt('people.watchEvery')}</span>
          <Select id={`${ids}-every`} value={String(settings.everySec)} onChange={(v) => saveWatchSettings({ everySec: Number(v) })} options={WATCH_EVERY_CHOICES.map((n) => ({ value: String(n), label: pt('people.seconds', { n }) }))} />
        </label>
      )}
    </>
  );
}

interface PersonValues {
  id?: string;
  name: string;
  nickname: string;
  relationship: string;
  role?: IdentityRole;
  language: string;
  style: string;
  enabled: boolean;
  pin?: string;
}

/** Add a person, or edit one. The owner keeps their role and cannot be disabled, so neither is offered. */
function PersonForm({ title, profile, pinLength, roles, onSave, onCancel, onProblem }: { title: string; profile?: IdentityProfileRaw; pinLength: number; roles: readonly IdentityRole[]; onSave: (values: PersonValues) => Promise<void>; onCancel: () => void; onProblem: (text: string) => void }) {
  const ids = useId();
  const owner = profile?.role === 'owner';
  const [name, setName] = useState(profile?.name ?? '');
  const [nickname, setNickname] = useState(profile?.nickname ?? '');
  const [relationship, setRelationship] = useState(profile?.relationship ?? '');
  const [role, setRole] = useState<IdentityRole>(profile?.role && profile.role !== 'owner' ? profile.role : 'family');
  const [language, setLanguage] = useState(profile?.language ?? '');
  const [style, setStyle] = useState(profile?.style ?? '');
  const [enabled, setEnabled] = useState(profile?.enabled !== false);
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);

  const languages = [
    { value: '', label: pt('people.lang.same') },
    { value: 'en', label: pt('people.lang.en') },
    { value: 'bn', label: pt('people.lang.bn') },
    ...(language && language !== 'en' && language !== 'bn' ? [{ value: language, label: language }] : []),
  ];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return onProblem(pt('people.r.name_needed'));
    if (!profile && pin) {
      const problem = newPinProblem(pin, again, pinLength);
      if (problem) return onProblem(problem);
    }
    const typed = pin;
    setPin('');
    setAgain('');
    setBusy(true);
    await onSave({
      ...(profile?.id ? { id: profile.id } : {}),
      name: name.trim(),
      nickname: nickname.trim(),
      relationship: relationship.trim(),
      ...(owner ? {} : { role }),
      language,
      style: style.trim(),
      enabled: owner ? true : enabled,
      ...(!profile && typed ? { pin: typed } : {}),
    });
    setBusy(false);
  };

  return (
    <form className="nx-set-form" aria-label={title} onSubmit={(e) => void submit(e)}>
      <h4 className="nx-micro nx-set-group-title">{title}</h4>
      <TextField id={`${ids}-name`} label={pt('people.f.name')} value={name} onChange={setName} max={60} />
      <TextField id={`${ids}-nick`} label={pt('people.f.nickname')} value={nickname} onChange={setNickname} max={40} />
      <TextField id={`${ids}-rel`} label={pt('people.f.relationship')} value={relationship} onChange={setRelationship} max={40} />
      {!owner && (
        <label className="nx-field" htmlFor={`${ids}-role`}>
          <span className="nx-set-label">{pt('people.f.role')}</span>
          <Select id={`${ids}-role`} value={role} onChange={(v) => setRole(v as IdentityRole)} options={roles.filter((r) => r !== 'owner').map((r) => ({ value: r, label: roleText(r) }))} />
        </label>
      )}
      <label className="nx-field" htmlFor={`${ids}-lang`}>
        <span className="nx-set-label">{pt('people.f.language')}</span>
        <Select id={`${ids}-lang`} value={language} onChange={setLanguage} options={languages} />
      </label>
      <TextField id={`${ids}-style`} label={pt('people.f.style')} value={style} onChange={setStyle} max={200} hint={pt('people.f.styleHint')} />
      {!owner && <Toggle label={pt('people.f.enabled')} checked={enabled} onChange={setEnabled} hint={pt('people.f.enabledHint')} />}
      {!profile && (
        <>
          <PinField id={`${ids}-pin`} label={pt('people.f.pin', { n: pinLength })} value={pin} onChange={setPin} length={pinLength} />
          {pin && <PinField id={`${ids}-again`} label={pt('people.pinAgain')} value={again} onChange={setAgain} length={pinLength} />}
        </>
      )}
      <div className="nx-row-buttons">
        <button type="submit" className="nx-btn nx-btn-primary" disabled={busy}>
          {pt('people.save')}
        </button>
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

interface PersonProps extends Fakes {
  ipc: IpcClient;
  profile: IdentityProfileRaw;
  status: IdentityStatus;
  roles: readonly IdentityRole[];
  actions: readonly string[];
  effects: readonly IdentityEffect[];
  open: boolean;
  onToggle: () => void;
  run: Run;
  says: Says;
  onProblem: (text: string) => void;
  onNeedProof: () => void;
  onChanged: () => void;
  /** A conversation with Jarvis is open. */
  live: boolean;
}

type Panel = 'edit' | 'pin' | null;

/** One person: a summary line, and (opened) consent, face scan, voice recordings, samples, PIN, memory, permissions, delete. */
function Person({ ipc, profile, status, roles, actions, effects, open, onToggle, run, says, onProblem, onNeedProof, onChanged, live, engine, scan, record, random }: PersonProps) {
  const ids = useId();
  const id = profile.id ?? '';
  const name = shownName(profile);
  const owner = profile.role === 'owner';
  const [panel, setPanel] = useState<Panel>(null);
  const [ask, setAsk] = useState<IdentityModality | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [enrol, setEnrol] = useState(false);
  const [voice, setVoice] = useState(false);
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const faces = profile.faceSamples ?? 0;
  const voices = profile.voiceSamples ?? 0;
  const canScan = faceMeshAvailable();

  const setConsent = (modality: IdentityModality, on: boolean) => {
    // Giving consent shows the wording first; taking it back is one click.
    if (on) return setAsk(modality);
    void run(() => ipc.invoke('identity:consent-set', { profileId: id, modality, granted: false }), modality === 'memory' ? pt('people.consentWithdrawnMemory') : pt('people.consentWithdrawn'));
  };

  const savePin = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = newPinProblem(pin, again, status.pinLength);
    if (problem) return onProblem(problem);
    const typed = pin;
    setPin('');
    setAgain('');
    if (await run(() => ipc.invoke('identity:pin-set', { profileId: id, pin: typed }), pt('people.pinSaved'))) setPanel(null);
  };

  // A face scan and a voice recording each need recognition switched on and that person's own consent.
  const bioOff = !status.biometrics;
  const scanNote = bioOff ? '' : !canScan ? pt('people.scanNoReader') : !granted(profile, 'face') ? pt('people.scanNeedsConsent') : '';
  const voiceNote = bioOff ? '' : !granted(profile, 'voice') ? pt('people.voiceNeedsConsent') : '';

  return (
    <li className="nx-person" data-enabled={profile.enabled === false ? 'false' : 'true'}>
      <div className="nx-person-head">
        <span className="nx-person-name">{name}</span>
        <span className="nx-set-label">
          {[roleText(profile.role), profile.enabled === false ? pt('people.disabled') : pt('people.enabled')].join(' · ')}
        </span>
        <button type="button" className="nx-btn nx-btn-small" aria-expanded={open} aria-controls={`${ids}-more`} onClick={onToggle}>
          {pt('people.manage', { name })}
        </button>
      </div>
      <p className="nx-set-hint">{[pt('people.faceSamples', { n: faces }), pt('people.voiceSamples', { n: voices }), profile.hasPin ? pt('people.hasPin') : pt('people.noPin'), consentLine(profile)].join(' · ')}</p>
      {open && (
        <div className="nx-person-more" id={`${ids}-more`}>
          <div className="nx-row-buttons">
            <button type="button" className="nx-btn" aria-expanded={panel === 'edit'} onClick={() => setPanel(panel === 'edit' ? null : 'edit')}>
              {pt('people.edit', { name })}
            </button>
            <button type="button" className="nx-btn" aria-expanded={panel === 'pin'} onClick={() => setPanel(panel === 'pin' ? null : 'pin')}>
              {pt('people.setPin')}
            </button>
            {!bioOff && !scanNote && (
              <button type="button" className="nx-btn" onClick={() => setEnrol(true)}>
                {pt('people.scanFace')}
              </button>
            )}
            {!bioOff && !voiceNote && (
              <button type="button" className="nx-btn" onClick={() => setVoice(true)}>
                {pt('people.recordVoice')}
              </button>
            )}
            {faces > 0 && (
              <button type="button" className="nx-btn" onClick={() => void run(() => ipc.invoke('identity:biometric-clear', { profileId: id, modality: 'face' }), pt('people.samplesRemoved'))}>
                {pt('people.removeFace')}
              </button>
            )}
            {voices > 0 && (
              <button type="button" className="nx-btn" onClick={() => void run(() => ipc.invoke('identity:biometric-clear', { profileId: id, modality: 'voice' }), pt('people.samplesRemoved'))}>
                {pt('people.removeVoice')}
              </button>
            )}
            {!owner && (
              <button type="button" className="nx-btn nx-btn-danger" onClick={() => setConfirmDelete(true)}>
                {pt('people.delete')}
              </button>
            )}
          </div>
          {bioOff && <p className="nx-set-hint">{pt('people.needsBio')}</p>}
          {scanNote && <p className="nx-set-hint">{scanNote}</p>}
          {voiceNote && <p className="nx-set-hint">{voiceNote}</p>}

          {panel === 'edit' && (
            <PersonForm
              title={pt('people.edit', { name })}
              profile={profile}
              pinLength={status.pinLength}
              roles={roles}
              onCancel={() => setPanel(null)}
              onProblem={onProblem}
              onSave={async (values) => {
                if (await run(() => ipc.invoke('identity:profile-save', values), pt('people.saved'))) setPanel(null);
              }}
            />
          )}
          {panel === 'pin' && (
            <form className="nx-set-form nx-pin-form" onSubmit={(e) => void savePin(e)}>
              <h4 className="nx-micro nx-set-group-title">{pt('people.setPin')}</h4>
              <PinField id={`${ids}-pin`} label={pt('people.newPin', { n: status.pinLength })} value={pin} onChange={setPin} length={status.pinLength} autoFocus />
              <PinField id={`${ids}-again`} label={pt('people.pinAgain')} value={again} onChange={setAgain} length={status.pinLength} />
              <div className="nx-row-buttons">
                <button type="submit" className="nx-btn nx-btn-primary">
                  {pt('people.savePin')}
                </button>
                <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setPanel(null)}>
                  {t('common.cancel')}
                </button>
              </div>
            </form>
          )}

          <h4 className="nx-micro nx-set-group-title">{pt('people.consent')}</h4>
          {MODALITIES.map((m) => (
            <Toggle key={m} label={pt(`people.consent.${m}` as PeopleKey)} checked={granted(profile, m)} onChange={(on) => setConsent(m, on)} />
          ))}
          <p className="nx-set-hint">{pt('people.consentHint')}</p>

          <PersonMemory ipc={ipc} profile={profile} status={status} run={run} says={says} onNeedProof={onNeedProof} />

          <h4 className="nx-micro nx-set-group-title">{pt('people.perms')}</h4>
          <p className="nx-set-hint">{pt('people.permsHint')}</p>
          {actions.map((action) => (
            <div className="nx-perm-row" key={action}>
              <label className="nx-set-label" htmlFor={`${ids}-perm-${action}`}>
                {actionText(action)}
              </label>
              <Select
                id={`${ids}-perm-${action}`}
                value={profile.overrides?.[action] ?? ''}
                aria-describedby={`${ids}-eff-${action}`}
                onChange={(effect) => void run(() => ipc.invoke('identity:permission-set', { profileId: id, action, effect: effect as IdentityEffect | '' }), pt('people.permSaved'))}
                options={[{ value: '', label: pt('people.roleDefault') }, ...effects.map((e) => ({ value: e, label: effectText(e) }))]}
              />
              <p className="nx-set-hint" id={`${ids}-eff-${action}`}>
                {pt('people.effective', { effect: effectText(profile.permissions?.[action]) })}
              </p>
            </div>
          ))}
        </div>
      )}

      {ask && (
        <ConsentDialog
          modality={ask}
          name={name}
          personMemory={status.personMemory}
          onClose={() => setAsk(null)}
          onAgree={async () => {
            const modality = ask;
            setAsk(null);
            await run(() => ipc.invoke('identity:consent-set', { profileId: id, modality, granted: true, textVersion: status.consentTextVersion }), pt('people.consentGiven'));
          }}
        />
      )}
      {confirmDelete && (
        <Dialog titleId={`${ids}-del`} title={pt('people.deleteTitle', { name })} kicker={pt('people.title')} onClose={() => setConfirmDelete(false)}>
          <div className="nx-face-body">
            <p className="nx-set-intro">{pt('people.deleteBody', { name })}</p>
            <div className="nx-set-actions">
              <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setConfirmDelete(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="nx-btn nx-btn-danger"
                onClick={() => {
                  setConfirmDelete(false);
                  void run(() => ipc.invoke('identity:profile-delete', { id }), pt('people.deleted'));
                }}
              >
                {pt('people.deleteConfirm')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {enrol && <FaceEnrolDialog ipc={ipc} profileId={id} name={name} replaces={faces > 0} onNeedProof={onNeedProof} onSaved={onChanged} onClose={() => setEnrol(false)} engine={engine} scan={scan} />}
      {voice && <VoiceEnrolDialog ipc={ipc} profileId={id} name={name} speaks={profile.language ?? ''} replaces={voices > 0} live={live} onNeedProof={onNeedProof} onSaved={onChanged} onClose={() => setVoice(false)} record={record} random={random} />}
    </li>
  );
}

/** The consent wording, shown before any consent is recorded: what is stored, where, and how to take it back. */
function ConsentDialog({ modality, name, personMemory, onAgree, onClose }: { modality: IdentityModality; name: string; /** "Each person has their own memory" is on. */ personMemory: boolean; onAgree: () => Promise<void>; onClose: () => void }) {
  const ids = useId();
  const biometric = modality !== 'memory';
  return (
    <Dialog titleId={`${ids}-title`} title={pt(`people.consentTitle.${modality}` as PeopleKey)} kicker={name} onClose={onClose}>
      <div className="nx-face-body">
        <p className="nx-set-intro">{pt('people.consentLead', { name })}</p>
        <ul className="nx-face-facts">
          <li>{pt(`people.fact.${modality}` as PeopleKey)}</li>
          {/* A memory of their own is kept only while that switch is on: say so when it is off. */}
          {!biometric && !personMemory && <li>{pt('people.mem.switchOffNote')}</li>}
          {biometric && <li>{pt('people.fact.where')}</li>}
          {biometric && <li>{pt('people.fact.notProof')}</li>}
          <li>{pt('people.fact.withdraw')}</li>
          <li>{biometric ? pt('people.fact.deleted') : pt('people.fact.memoryStop')}</li>
        </ul>
        <div className="nx-set-actions">
          <button type="button" className="nx-btn nx-btn-ghost" onClick={onClose}>
            {pt('people.notNow')}
          </button>
          <button type="button" className="nx-btn nx-btn-primary" onClick={() => void onAgree()}>
            {pt('people.agree')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
