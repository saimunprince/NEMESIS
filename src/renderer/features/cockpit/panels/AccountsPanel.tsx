import { useEffect, useState } from 'react';
import type { IpcClient } from '../../../services/ipc';
import { listConnectors, type Connector } from '../../../services/connectors';
import { language } from '../../../i18n';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { ck } from '../strings';
import type { Slot } from './slot';

/** What the last real request to a connector proved. Green only for a checked connection. */
export function accountState(c: Pick<Connector, 'enabled' | 'status'>): 'ok' | 'error' | 'untested' | 'off' {
  if (!c.enabled) return 'off';
  return c.status.state === 'connected' ? 'ok' : c.status.state === 'error' ? 'error' : 'untested';
}

const WORD = { ok: 'accountOk', error: 'accountError', untested: 'accountUntested', off: 'accountOff' } as const;

/** The connectors as the last real request left them; `null` before the first answer. Does nothing without `ipc`. */
export function useAccounts(ipc: IpcClient | null): { list: Connector[] | null; failed: boolean } {
  const [list, setList] = useState<Connector[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!ipc) return;
    let gone = false;
    const read = async () => {
      const res = await listConnectors(ipc);
      if (gone) return;
      if (res.ok) {
        setList(res.connectors);
        setFailed(false);
      } else setFailed(true);
    };
    void read();
    const off = ipc.on('connectors:event', () => void read());
    return () => {
      gone = true;
      off();
    };
  }, [ipc]);
  return { list, failed };
}

/** ITACHI's height for the panel: a head, 44 for each row of two, and a foot. */
export const accountsHeight = (count: number): number => 56 + Math.max(1, Math.ceil(count / 2)) * 44 + 10;

/** Accounts (plan row U42): two columns of rings, lit when the last real request worked, "N of M connected". */
export function AccountsPanel({ ipc, accounts, ...slot }: Slot & { ipc: IpcClient; accounts?: { list: Connector[] | null; failed: boolean } }) {
  const title = ck('accountsTitle');
  const own = useAccounts(accounts ? null : ipc);
  const { list, failed } = accounts ?? own;

  const ok = (list ?? []).filter((c) => accountState(c) === 'ok').length;
  return (
    <Panel title={title} note={list?.length ? ck('connectedOf', { n: ok, m: list.length }) : undefined} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      {!list?.length ? (
        <p {...arrive(0.14, 'ck-empty')}>{failed ? ck('coreSilent') : list ? ck('noAccounts') : ck('noReading')}</p>
      ) : (
        <ul className="ck-accounts">
          {list.map((c, i) => {
            const state = accountState(c);
            return (
              <li key={c.id} data-state={state} {...arrive(0.14 + i * 0.05, 'ck-account')}>
                <span className="ck-account-ring" aria-hidden="true" />
                <span className="ck-account-name">{c.name}</span>
                <span className="ck-account-word">{ck(WORD[state])}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
