import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { followSystemMotion, motionPreference, setFollowSystemMotion, setMotionPreference, systemReducedMotion } from '../../services/motion';
import { currentQuality, qualityChoice, setQualityChoice, type QualityChoice } from '../../services/quality';
import { ownColours, setOwnColours, setStyleChoice, styleChoice, type OrbStyleChoice } from '../../services/orbLook';
import { t } from '../../i18n';
import { bootEnabled, setBootEnabled } from '../boot/logic';
import { setSfxEnabled, sfxEnabled } from '../../services/sfx';
import { quickCommandsOn, setQuickCommandsOn } from '../../services/quickCommands';
import { Group, Section, Segmented, Toggle } from './ui';
import { LanguageControl } from './LanguageControl';
import { AssistantNameControl } from './AssistantNameControl';
import { AskSettingsGroup } from '../area-select/AskSettingsGroup';
import { AnswerCardsGroup } from '../cards/AnswerCardsGroup';
import { WalkthroughGroup } from './WalkthroughGroup';
import { ScreenControlGroup } from './ScreenControlGroup';
import { DrawGroup } from './DrawGroup';
import { PointerPreviewGroup } from './PointerPreviewGroup';
import { ElementTableGroup } from './ElementTableGroup';
import { TextLaneGroup } from './TextLaneGroup';
import { LiveGroup } from './LiveGroup';
import { cmt } from './cliMotionStrings';
import { readHomeStyle, saveHomeStyle, type HomeStyle } from '../../services/homeStyle';
import { ck } from '../cockpit/strings';

interface Props {
  ipc: IpcClient;
  onRerunSetup?: () => void;
}

/** The interface's language, calmer motion, drawing quality, sounds, and the first-time setup again. */
export function InterfaceSection({ ipc, onRerunSetup }: Props) {
  const [reduce, setReduce] = useState(motionPreference);
  const [follow, setFollow] = useState(followSystemMotion);
  const [boot, setBoot] = useState(bootEnabled);
  const [sounds, setSounds] = useState(sfxEnabled);
  const [quick, setQuick] = useState(quickCommandsOn);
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
  const [orbStyle, setOrbStyle] = useState<OrbStyleChoice>(() => styleChoice());
  const [own, setOwn] = useState(() => ownColours());
  const system = systemReducedMotion();
  const [home, setHome] = useState<HomeStyle>(readHomeStyle);

  return (
    <Section id="nx-set-interface" title={t('iface.title')} intro={t('iface.intro')}>
      <Group title={t('iface.language')} hint={t('iface.languageHint')}>
        <LanguageControl ipc={ipc} />
      </Group>
      <Group title={t('iface.name')} hint={t('iface.nameHint', { factory: 'Jarvis' })} fold>
        <AssistantNameControl ipc={ipc} />
      </Group>
      {/* ITACHI adoption plan, wave 3: the cockpit home is a preview the user turns on. */}
      <Group title={ck('styleTitle')} hint={ck('styleHint')}>
        <Segmented
          label={ck('styleLabel')}
          value={home}
          choices={[
            { value: 'classic', label: ck('styleClassic') },
            { value: 'cockpit', label: ck('styleCockpit') },
          ]}
          onChange={(next) => {
            if (saveHomeStyle(next)) setHome(next);
          }}
        />
      </Group>
      {/* Plan R17: the user's own switch (off by default) and whether the system's choice counts. */}
      <Group title={t('iface.motion')} hint={follow && system ? cmt('motion.systemOn') : undefined}>
        <Toggle
          label={t('iface.reduceMotion')}
          checked={reduce}
          onChange={(on) => {
            setReduce(on);
            setMotionPreference(on);
          }}
          hint={cmt('motion.hint')}
        />
        <Toggle
          label={cmt('motion.follow')}
          checked={follow}
          onChange={(on) => {
            setFollow(on);
            setFollowSystemMotion(on);
          }}
          hint={cmt('motion.followHint')}
        />
      </Group>
      <Group title={t('iface.orb')} hint={t('iface.orbHint')} fold>
        <Segmented
          label={t('iface.orbLabel')}
          value={orbStyle}
          onChange={(v) => {
            setOrbStyle(v);
            setStyleChoice(v);
          }}
          choices={[
            { value: 'character', label: t('iface.orbCharacter'), hint: t('iface.orbCharacterHint') },
            { value: 'holo', label: t('iface.orbHolo'), hint: t('iface.orbHoloHint') },
            { value: 'aura', label: t('iface.orbAura'), hint: t('iface.orbAuraHint') },
          ]}
        />
        <Toggle
          label={t('iface.orbOwn')}
          checked={own}
          disabled={orbStyle === 'holo'}
          onChange={(on) => {
            setOwn(on);
            setOwnColours(on);
          }}
          hint={t('iface.orbOwnHint')}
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
      <AnswerCardsGroup ipc={ipc} />
      <Group title={t('iface.quick')}>
        <Toggle
          label={t('iface.quickOn')}
          checked={quick}
          onChange={(on) => {
            setQuick(on);
            setQuickCommandsOn(on);
          }}
          hint={t('iface.quickHint')}
          fold
        />
      </Group>
      <AskSettingsGroup ipc={ipc} />
      <ScreenControlGroup ipc={ipc} />
      <WalkthroughGroup ipc={ipc} />
      <DrawGroup ipc={ipc} />
      <PointerPreviewGroup ipc={ipc} />
      <ElementTableGroup ipc={ipc} />
      <TextLaneGroup ipc={ipc} />
      <LiveGroup ipc={ipc} />
      <Group title={t('iface.sounds')}>
        <Toggle
          label={t('iface.soundsOn')}
          checked={sounds}
          onChange={(on) => {
            setSounds(on);
            setSfxEnabled(on);
          }}
          hint={t('iface.soundsHint')}
          fold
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
