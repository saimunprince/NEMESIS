import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { checkSecurityLog, type LogCheck } from '../../services/webSafety';
import { wst } from './strings';
import '../../styles/websafety.css';

function when(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}

/** Status → Security log: "Log intact" or "Log was changed at entry N", from the hash chain (security:verify). */
export function LogCheckLine({ ipc }: { ipc: IpcClient }) {
  const [check, setCheck] = useState<LogCheck | 'checking'>('checking');

  const run = useCallback(async () => {
    setCheck('checking');
    setCheck(await checkSecurityLog(ipc));
  }, [ipc]);

  useEffect(() => {
    let live = true;
    void checkSecurityLog(ipc).then((r) => {
      if (live) setCheck(r);
    });
    return () => {
      live = false;
    };
  }, [ipc]);

  let text: string;
  let tone: 'good' | 'bad' | 'dim';
  if (check === 'checking') {
    text = wst('log.checking');
    tone = 'dim';
  } else if (check.kind === 'intact') {
    text = check.legacy ? wst('log.intactOld', { n: check.entries, old: check.legacy }) : wst('log.intact', { n: check.entries });
    tone = 'good';
  } else if (check.kind === 'changed') {
    const time = when(check.ts);
    text = check.cut ? wst('log.cut') : time ? wst('log.changedAt', { n: check.at, time }) : wst('log.changed', { n: check.at });
    tone = 'bad';
  } else {
    text = wst('log.unavailable');
    tone = 'dim';
  }

  return (
    <div className="nx-logcheck" data-tone={tone}>
      <p className="nx-logcheck-line" role={tone === 'bad' ? 'alert' : 'status'} title={wst('log.hint')}>
        <span className="nx-logcheck-dot" aria-hidden="true" />
        {text}
      </p>
      <button type="button" className="nx-btn nx-btn-small" onClick={() => void run()} disabled={check === 'checking'}>
        {wst('log.again')}
      </button>
    </div>
  );
}
