import { useEffect, useId, useState } from 'react';
import { Select } from '../../components/Select';
import { t } from '../../i18n';
import type { ConfigPatch, VoiceConfig } from '../../types/ipc';
import type { IpcClient } from '../../services/ipc';
import { MAX_SPEECH_LANGUAGES, SPEECH_LANGUAGES, speechLanguage } from '../../services/speechLanguages';
import { meetingStatus, requestMeetingStart, setMeetingSettings, type MeetingStatus } from '../../services/meeting';
import { brainText, routeText } from '../meeting/MeetingNotes';
import { meetingError, mt } from '../meeting/strings';
import { errorText, savedNote } from './logic';
import { Group, SaveStatus, Toggle, useSaveState } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';
import '../../styles/meeting.css';

type WithLanguages = VoiceConfig & { speechLanguages?: string[] };

/**
 * Settings › Voice › Speech languages (B8): up to MAX_SPEECH_LANGUAGES more languages Jarvis hears
 * and speaks, beside Bangla and English. Each says plainly what works: online speaking (GA or a Google
 * preview), and that offline voices cannot speak it. The interface language is not changed.
 */
export function SpeechLanguagesGroup({ voice, conversationLive }: { voice: VoiceConfigApi; conversationLive: boolean }) {
  const save = useSaveState();
  const pickId = useId();
  const config = voice.config as WithLanguages | null;
  const chosen = config?.speechLanguages ?? [];
  const left = SPEECH_LANGUAGES.filter((l) => !chosen.includes(l.code));
  const [pick, setPick] = useState('');
  if (!config) return null;

  const apply = async (next: string[]) => {
    save.saving();
    const result = await voice.save({ speechLanguages: next } as ConfigPatch);
    if (result.ok) {
      save.saved(savedNote(conversationLive));
      setPick('');
    } else save.failed(errorText(result));
  };
  const full = chosen.length >= MAX_SPEECH_LANGUAGES;

  return (
    <Group title={mt('slang.title')} hint={mt('slang.hint', { max: MAX_SPEECH_LANGUAGES })}>
      {chosen.length === 0 ? (
        <p className="nx-set-hint">{mt('slang.none')}</p>
      ) : (
        <ul className="nx-slang-list">
          {chosen.map((code) => {
            const lang = speechLanguage(code);
            if (!lang) return null;
            return (
              <li key={code} className="nx-slang-item">
                <span className="nx-slang-name">
                  <strong>{lang.name}</strong>
                  <span className="nx-slang-native" lang={code}>
                    {lang.native}
                  </span>
                  <span className="nx-slang-note">{lang.speak === 'ga' ? mt('slang.ga') : mt('slang.preview')}</span>
                  <span className="nx-slang-note">{mt('slang.offline')}</span>
                </span>
                <button
                  type="button"
                  className="nx-btn nx-btn-small"
                  disabled={save.busy}
                  onClick={() => void apply(chosen.filter((c) => c !== code))}
                  aria-label={mt('slang.remove', { name: lang.name })}
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {full ? (
        <p className="nx-set-hint">{mt('slang.max', { max: MAX_SPEECH_LANGUAGES })}</p>
      ) : (
        <div className="nx-slang-add">
          <label htmlFor={pickId} className="nx-sr-only">
            {mt('slang.choose')}
          </label>
          <Select id={pickId} value={pick} onChange={setPick} disabled={save.busy} options={[{ value: '', label: mt('slang.choose') }, ...left.map((l) => ({ value: l.code, label: `${l.name} · ${l.native}` }))]} />
          <button type="button" className="nx-btn nx-btn-small" disabled={!pick || save.busy} onClick={() => void apply([...chosen, pick])}>
            {mt('slang.add')}
          </button>
        </div>
      )}
      {config.mode === 'cloud' && chosen.length > 0 && <p className="nx-set-hint">{mt('slang.cloudClip')}</p>}
      <SaveStatus state={save.state} />
    </Group>
  );
}

/**
 * Settings › Voice › Meeting notes (B7): the offer when a call starts (default on; it only offers),
 * the summary and keep-the-recording defaults (summary on, recording NOT kept), where the speech goes,
 * and a button to start now.
 */
export function MeetingNotesGroup({ ipc }: { ipc: IpcClient }) {
  const save = useSaveState();
  // Which switch saved last: its "Saved" shows right under it.
  const [which, setWhich] = useState<keyof MeetingStatus['settings'] | null>(null);
  const [status, setStatus] = useState<MeetingStatus | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    void meetingStatus(ipc).then((s) => {
      if (!live) return;
      if (s.ok) setStatus(s);
      else setError(meetingError(s.code));
    });
    return () => {
      live = false;
    };
  }, [ipc]);

  const set = async (patch: Partial<MeetingStatus['settings']>) => {
    if (!status) return;
    setWhich((Object.keys(patch)[0] as keyof MeetingStatus['settings']) ?? null);
    save.saving();
    const res = await setMeetingSettings(ipc, patch);
    if (res.ok) {
      setStatus({ ...status, settings: { offer: res.offer, keepAudio: res.keepAudio, summary: res.summary } });
      save.saved(t('common.saved'));
    } else save.failed(meetingError(res.code));
  };

  const route = status ? routeText(status.route) : '';
  return (
    <Group title={mt('meet.set.title')} hint={mt('meet.set.hint')}>
      {error && <p className="nx-set-hint">{mt('meet.set.unavailable', { why: error })}</p>}
      {status && (
        <>
          <Toggle label={mt('meet.set.offer')} checked={status.settings.offer} disabled={save.busy} onChange={(on) => void set({ offer: on })} />
          {which === 'offer' && <SaveStatus state={save.state} />}
          <Toggle
            label={mt('meet.set.summary')}
            checked={status.settings.summary}
            disabled={save.busy}
            onChange={(on) => void set({ summary: on })}
            hint={status.brain ? mt('meet.prepBrain', { brain: brainText(status.brain) }) : mt('meet.prepNoBrain')}
          />
          {which === 'summary' && <SaveStatus state={save.state} />}
          <Toggle label={mt('meet.set.keep')} checked={status.settings.keepAudio} disabled={save.busy} onChange={(on) => void set({ keepAudio: on })} />
          {which === 'keepAudio' && <SaveStatus state={save.state} />}
          <p className="nx-set-hint">{route ? mt('meet.set.route', { route }) : mt('meet.set.unavailable', { why: meetingError(status.code || 'failed') })}</p>
          <button type="button" className="nx-btn nx-btn-small" disabled={!status.route} onClick={() => requestMeetingStart()}>
            {mt('meet.set.startNow')}
          </button>
        </>
      )}
      {(!status || which === null) && <SaveStatus state={save.state} />}
    </Group>
  );
}
