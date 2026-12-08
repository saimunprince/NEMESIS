import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { motionPreference, setMotionPreference, systemReducedMotion } from '../../services/motion';
import { currentQuality, qualityChoice, setQualityChoice, type QualityChoice } from '../../services/quality';
import { t } from '../../i18n';
import { bootEnabled, setBootEnabled } from '../boot/logic';
import { setSfxEnabled, sfxEnabled } from '../../services/sfx';
import { Group, Section, Segmented, Toggle } from './ui';
import { LanguageControl } from './LanguageControl';

interface Props {
  ipc: IpcClient;
  onClassic: () => void;
  switching: boolean;
  switchError: string | null;
  onRerunSetup?: () => void;
}

/** Which interface to use, its language, calmer motion, and the first-time setup again. */
export function InterfaceSection({ ipc, onClassic, switching, switchError, onRerunSetup }: Props) {
  const [reduce, setReduce] = useState(motionPreference);
  const [boot, setBoot] = useState(bootEnabled);
  const [sounds, setSounds] = useState(sfxEnabled);
  // Floating on the desktop: null until the main process has answered (or when it cannot).
  const [floating, setFloating] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void ipc.invoke('presence:get-state').then((r) => {
      if (live && r && 'prefs' in r) setFloating(r.prefs.enabled);
    });
    return () => {
      live = false;
    };
  }, [ipc]);
  const [quality, setQuality] = useState<QualityChoice>(qualityChoice);
  const system = systemReducedMotion();

  return (
    <Section id="nx-set-interface" title={t('iface.title')} intro={t('iface.intro')}>
      <Group title={t('iface.title')} hint={t('iface.sameHint')}>
        <p className="nx-set-current">
          <span className="nx-micro">{t('iface.inUse')}</span> {t('iface.newUi')} <span className="nx-tag">{t('app.preview')}</span>
        </p>
        <button type="button" className="nx-btn" onClick={onClassic} disabled={switching}>
          {switching ? t('iface.switching') : t('iface.toClassic')}
        </button>
        {switchError && (
          <p className="nx-set-status" data-kind="error" role="alert">
            {t('iface.switchFailed', { error: switchError })}
          </p>
        )}
      </Group>
      <Group title={t('iface.language')} hint={t('iface.languageHint')}>
        <LanguageControl ipc={ipc} />
      </Group>
      <Group title={t('iface.motion')}>
        <Toggle
          label={t('iface.reduceMotion')}
          checked={reduce || system}
          disabled={system}
          onChange={(on) => {
            setReduce(on);
            setMotionPreference(on);
          }}
          hint={system ? t('iface.motionSystem') : t('iface.motionHint')}
        />
      </Group>
      <Group title={t('iface.quality')} hint={t('iface.qualityHint')}>
        <Segmented
          label={t('iface.qualityLabel')}
          value={quality}
          onChange={(v) => {
            setQuality(v);
            setQualityChoice(v);
          }}
          choices={[
            { value: 'auto', label: t('iface.qualityAuto'), hint: t('iface.qualityAutoHint', { quality: currentQuality() }) },
            { value: 'cinematic', label: t('iface.qualityCinematic'), hint: t('iface.qualityCinematicHint') },
            { value: 'balanced', label: t('iface.qualityBalanced'), hint: t('iface.qualityBalancedHint') },
            { value: 'lightweight', label: t('iface.qualityLightweight'), hint: t('iface.qualityLightweightHint') },
          ]}
        />
      </Group>
      <Group title={t('iface.boot')}>
        <Toggle
          label={t('iface.bootShow')}
          checked={boot}
          onChange={(on) => {
            setBoot(on);
            setBootEnabled(on);
          }}
          hint={t('iface.bootHint')}
        />
      </Group>
      {floating !== null && (
        <Group title={t('iface.floating')}>
          <Toggle
            label={t('iface.floatingOn')}
            checked={floating}
            onChange={(on) => {
              setFloating(on);
              void ipc.invoke('presence:set-prefs', { enabled: on }).then((r) => {
                if (r && 'prefs' in r) setFloating(r.prefs.enabled);
                else setFloating(!on);
              });
            }}
            hint={t('iface.floatingHint')}
          />
        </Group>
      )}
      <Group title={t('iface.sounds')}>
        <Toggle
          label={t('iface.soundsOn')}
          checked={sounds}
          onChange={(on) => {
            setSounds(on);
            setSfxEnabled(on);
          }}
          hint={t('iface.soundsHint')}
        />
      </Group>
      {onRerunSetup && (
        <Group title={t('iface.setup')} hint={t('iface.setupHint')}>
          <button type="button" className="nx-btn" onClick={onRerunSetup}>
            {t('iface.setupRun')}
          </button>
        </Group>
      )}
    </Section>
  );
}
