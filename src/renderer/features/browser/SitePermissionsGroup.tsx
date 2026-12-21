import { useCallback, useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { BrowserSitePermission } from '../../types/ipc';
import { Group, LoadError, Loading } from '../settings/ui';
import { permissionWords } from './strings';
import './browser.css';

/**
 * Settings > Safety: what the person allowed or blocked when a site in the Jarvis Browser asked
 * (camera, microphone, location, notifications, clipboard reading), kept per site in the browser
 * settings (electron/services/browser/settings.js). Removing an answer makes the site ask again.
 */
export function SitePermissionsGroup({ ipc }: { ipc: IpcClient }) {
  const [list, setList] = useState<BrowserSitePermission[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    const r = await ipc.invoke('browser:permissions').catch(() => null);
    if (r && r.ok) setList(r.permissions);
    else setError(true);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const revoke = async (item: BrowserSitePermission) => {
    const r = await ipc.invoke('browser:permission-revoke', { origin: item.origin, permission: item.permission }).catch(() => null);
    if (r && r.ok) setList((l) => (l ?? []).filter((x) => !(x.origin === item.origin && x.permission === item.permission)));
    else void load();
  };

  return (
    <Group title={t('br.perm.title')} hint={t('br.perm.hint')}>
      {list === null && !error && <Loading />}
      {error && <LoadError text={t('br.perm.failed')} onRetry={() => void load()} />}
      {list !== null && list.length === 0 && <p className="nx-set-hint">{t('br.perm.none')}</p>}
      {list !== null && list.length > 0 && (
        <ul className="nx-site-perms">
          {list.map((item) => (
            <li key={`${item.origin} ${item.permission}`}>
              <span className="nx-site-perm-site">{item.origin}</span>
              <span>{permissionWords([item.permission])}</span>
              <span className="nx-micro">{item.allow ? t('br.perm.allowed') : t('br.perm.blocked')}</span>
              <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" aria-label={t('br.perm.revokeNamed', { site: item.origin, what: permissionWords([item.permission]) })} onClick={() => void revoke(item)}>
                {t('br.perm.revoke')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Group>
  );
}
