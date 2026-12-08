import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import { chooseDevice, chosenDevice, listDevices, testSpeaker, type AudioKind, type DeviceOption } from '../../services/audioDevices';
import { MicCheck } from '../onboarding/MicCheck';
import { Group } from './ui';

/** The label for one device row: the browser's own name, or a numbered stand-in before the microphone was allowed. */
export function deviceLabel(device: DeviceOption, index: number, kind: AudioKind): string {
  return device.label || t(kind === 'mic' ? 'audio.micN' : 'audio.speakerN', { n: index + 1 });
}

/** Microphone and speaker choice, each with a test. Applies right away, also during a conversation. */
export function AudioGroup() {
  const [mics, setMics] = useState<DeviceOption[] | null>(null);
  const [speakers, setSpeakers] = useState<DeviceOption[] | null>(null);
  const [mic, setMic] = useState(() => chosenDevice('mic'));
  const [speaker, setSpeaker] = useState(() => chosenDevice('speaker'));
  const [failed, setFailed] = useState(false);
  const [tone, setTone] = useState<'idle' | 'playing' | 'default'>('idle');

  const load = useCallback(async () => {
    try {
      const [m, s] = await Promise.all([listDevices('mic'), listDevices('speaker')]);
      setMics(m);
      setSpeakers(s);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const media = navigator.mediaDevices;
    if (!media?.addEventListener) return undefined;
    const onChange = () => void load();
    media.addEventListener('devicechange', onChange);
    return () => media.removeEventListener('devicechange', onChange);
  }, [load]);

  const pick = (kind: AudioKind, id: string) => {
    chooseDevice(kind, id);
    if (kind === 'mic') setMic(id);
    else setSpeaker(id);
  };

  const playTone = async () => {
    setTone('playing');
    const routed = await testSpeaker(speaker);
    setTimeout(() => setTone(routed ? 'idle' : 'default'), 1200);
  };

  const missing = (list: DeviceOption[] | null, id: string) => Boolean(id && list && !list.some((d) => d.id === id));

  return (
    <Group title={t('audio.title')} hint={t('audio.hint')}>
      {failed && <p className="nx-set-hint" data-kind="error">{t('audio.listFailed')}</p>}
      <label className="nx-set-label" htmlFor="nx-audio-mic">
        {t('audio.mic')}
      </label>
      <select id="nx-audio-mic" className="nx-input" value={mic} onChange={(e) => pick('mic', e.target.value)} disabled={!mics}>
        <option value="">{t('audio.systemDefault')}</option>
        {missing(mics, mic) && <option value={mic}>{t('audio.unplugged')}</option>}
        {(mics ?? []).map((d, i) => (
          <option key={d.id} value={d.id}>
            {deviceLabel(d, i, 'mic')}
          </option>
        ))}
      </select>
      {missing(mics, mic) && <p className="nx-set-hint">{t('audio.unpluggedHint')}</p>}
      <MicCheck key={mic} deviceId={mic} />

      <hr className="nx-set-divider" />
      <label className="nx-set-label" htmlFor="nx-audio-speaker">
        {t('audio.speaker')}
      </label>
      <select id="nx-audio-speaker" className="nx-input" value={speaker} onChange={(e) => pick('speaker', e.target.value)} disabled={!speakers}>
        <option value="">{t('audio.systemDefault')}</option>
        {missing(speakers, speaker) && <option value={speaker}>{t('audio.unplugged')}</option>}
        {(speakers ?? []).map((d, i) => (
          <option key={d.id} value={d.id}>
            {deviceLabel(d, i, 'speaker')}
          </option>
        ))}
      </select>
      {missing(speakers, speaker) && <p className="nx-set-hint">{t('audio.unpluggedHint')}</p>}
      <div className="nx-row-buttons">
        <button type="button" className="nx-btn" onClick={() => void playTone()} disabled={tone === 'playing'}>
          {tone === 'playing' ? t('audio.playing') : t('audio.testSpeaker')}
        </button>
      </div>
      {tone === 'default' && <p className="nx-set-hint" data-kind="error">{t('audio.speakerFallback')}</p>}
    </Group>
  );
}
