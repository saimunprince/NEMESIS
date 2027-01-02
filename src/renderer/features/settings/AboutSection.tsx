import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import { withName } from '../../i18n/name';
import type { IpcClient } from '../../services/ipc';
import { FeedbackGroup, type FeedbackFetch } from './FeedbackGroup';
import { Group, SaveStatus, Section, useSaveState } from './ui';
import { LegalLinks } from './PrivacyDataGroup';

/** The app's version and the diagnostics file (settings, versions and recent logs with keys and personal paths removed). */
export function AboutSection({ ipc, feedbackFetch, onTour }: { ipc: IpcClient; feedbackFetch?: FeedbackFetch; onTour?: () => void }) {
  const [version, setVersion] = useState<string | null | undefined>(undefined);
  const act = useSaveState();

  useEffect(() => {
    let alive = true;
    void ipc.invoke('get-app-version').then((v) => {
      if (alive) setVersion(typeof v === 'string' && v ? v : null);
    });
    return () => {
      alive = false;
    };
  }, [ipc]);

  const exportFile = async () => {
    act.saving();
    const result = await ipc.invoke('diagnostics:export');
    if (result && result.ok === true) act.saved(t('about.exported', { path: result.path }));
    else if (result && result.code === 'canceled') act.reset();
    else if (result && result.code === 'busy') act.failed(t('about.exportBusy'));
    else act.failed(t('about.exportFailed'));
  };

  return (
    <Section id="nx-set-about" title={t('about.title')} intro={t('about.intro')}>
      <Group title={t('about.version')}>
        <p className="nx-about-version">{version === undefined ? '…' : version ? `${withName('Jarvis')} ${version}` : t('about.unavailable')}</p>
      </Group>
      {/* Version 1: this build has no release key (electron/services/update-signature.js), so it never updates itself. */}
      <Group title={t('about.updates')}>
        <p className="nx-set-hint">{t('about.updatesNone')}</p>
      </Group>
      {onTour && (
        <Group title={t('tour.group')} hint={t('tour.groupHint')}>
          <div className="nx-row-buttons">
            <button type="button" className="nx-btn" onClick={onTour}>
              {t('tour.start')}
            </button>
          </div>
        </Group>
      )}
      <Group title={t('about.diagnostics')} hint={t('about.diagnosticsHint')}>
        <div className="nx-row-buttons">
          <button type="button" className="nx-btn" onClick={() => void exportFile()} disabled={act.busy}>
            {t('about.export')}
          </button>
        </div>
        <SaveStatus state={act.state} />
      </Group>
      <Group title={t('privacy.legalGroup')} hint={t('privacy.legalHint')}>
        <LegalLinks ipc={ipc} />
      </Group>
      <FeedbackGroup fetchImpl={feedbackFetch} />
    </Section>
  );
}
