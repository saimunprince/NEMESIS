import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { PhoneLinkInfo } from '../../types/ipc';
import { peopleRefusal, tx } from './logic';
import { Group, LoadError, Loading, Section } from './ui';
import { DevicesGroup } from './DevicesGroup';
import '../../styles/settings-extra.css';

const isInfo = (v: unknown): v is PhoneLinkInfo => Boolean(v && typeof v === 'object' && typeof (v as PhoneLinkInfo).signedIn === 'boolean' && Array.isArray((v as PhoneLinkInfo).urls));

/** Jarvis Remote: the phone app's address and its code to scan (needs the account). */
export function PhoneSection({ ipc, onAccount }: { ipc: IpcClient; onAccount: () => void }) {
  const [info, setInfo] = useState<PhoneLinkInfo | null>(null);
  const [error, setError] = useState(false);
  // People's rules refused starting the phone link (remote_control): said as such, not as a load error.
  const [refused, setRefused] = useState('');
  const [copied, setCopied] = useState(false);
  // UI-04: the page for phones on this Wi-Fi starts only on the button, never just by opening this page.
  const [starting, setStarting] = useState(false);
  const [tried, setTried] = useState(false);

  const load = useCallback(async (start = false) => {
    setError(false);
    setRefused('');
    const result = await ipc.invoke('phone-link:info', start ? { start: true } : {});
    if (isInfo(result)) setInfo(result);
    else {
      setRefused(peopleRefusal(result));
      setError(true);
    }
  }, [ipc]);

  const startLink = async () => {
    setStarting(true);
    try {
      await load(true);
    } finally {
      setStarting(false);
      setTried(true);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  const url = info?.urls[0] ?? '';
  const copy = async () => {
    const result = await ipc.invoke('clipboard-write', { text: url });
    setCopied(Boolean(result && (result as { success?: boolean }).success === true));
  };

  return (
    <Section id="nx-set-phone" title={t('phone.title')} intro={t('phone.intro')}>
      {!info && !error && <Loading what={t('phone.what')} />}
      {error && <LoadError text={refused || t('phone.failed')} onRetry={() => void load()} />}
      {info && !info.signedIn && (
        <Group>
          <p className="nx-set-empty">{t('phone.signInFirst')}</p>
          <div className="nx-row-buttons">
            <button type="button" className="nx-btn nx-btn-primary" onClick={onAccount}>
              {t('phone.openAccount')}
            </button>
          </div>
        </Group>
      )}
      {info && info.signedIn && (
        <Group title={t('phone.getApp')}>
          {!url && (
            <>
              <p className="nx-set-empty">{tried ? t('phone.noAddress') : t('phone.startHint')}</p>
              <div className="nx-row-buttons">
                <button type="button" className="nx-btn nx-btn-primary" disabled={starting} onClick={() => void startLink()}>
                  {starting ? t('phone.starting') : t('phone.start')}
                </button>
              </div>
            </>
          )}
          {url && (
            <div className="nx-phone-link">
              {info.qr && <img className="nx-phone-qr" src={info.qr} width={176} height={176} alt={t('phone.qrAlt')} />}
              <ol className="nx-phone-steps">
                <li>{t('phone.step1')}</li>
                <li>{t('phone.step2')}</li>
                <li>{t('phone.step3')}</li>
              </ol>
            </div>
          )}
          {url && (
            <div className="nx-set-inline">
              <code className="nx-phone-url">{url}</code>
              <button type="button" className="nx-btn nx-btn-small" onClick={() => void copy()}>
                {copied ? t('phone.copied') : t('phone.copy')}
              </button>
              {/* A screen reader does not hear the button's new word; it hears this. */}
              <span className="nx-visually-hidden" role="status">
                {copied ? t('phone.copied') : ''}
              </span>
            </div>
          )}
          {url && <p className="nx-set-hint">{info.hosted ? t('phone.anywhere') : t('phone.sameWifi')}</p>}
        </Group>
      )}
      {/* S03 / S04: the phones linked to this PC, their permissions and Revoke; notifications apart. */}
      <DevicesGroup ipc={ipc} />
      <Group title={tx('phone.how.title')}>
        <ol className="nx-phone-how">
          <li>
            <strong>{tx('phone.how.pc')}</strong>
            <span>{tx('phone.how.pcWhere')}</span>
          </li>
          {/* How the two reach each other is only said once the link itself has said it. */}
          {info?.signedIn && url && (
            <li data-phone-link={info.hosted ? 'internet' : 'wifi'}>
              <strong>{tx(info.hosted ? 'phone.how.internet' : 'phone.how.wifi')}</strong>
              <span>{tx('phone.how.account')}</span>
            </li>
          )}
          <li>
            <strong>{tx('phone.how.phone')}</strong>
            <span>{tx(info?.signedIn && url && !info.hosted ? 'phone.how.phoneWifi' : 'phone.how.phoneWhere')}</span>
          </li>
        </ol>
        <p className="nx-set-hint">{tx('phone.how.note')}</p>
      </Group>
      <Group title={t('phone.canDo')}>
        <ul className="nx-phone-can">
          <li>{t('phone.can1')}</li>
          <li>{t('phone.can2')}</li>
          <li>{t('phone.can3')}</li>
          <li>{t('phone.can4')}</li>
          <li>{t('phone.can5')}</li>
        </ul>
      </Group>
    </Section>
  );
}
