import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { CliCommandsState } from '../../types/ipc';
import { cmt } from './cliMotionStrings';
import { Group, SaveStatus, Toggle, useSaveState } from './ui';

/** A path as it would be typed in a shortcut: in double quotes when it has spaces or shell characters. */
const typed = (p: string) => (/[\s"'&|;<>()$`]/.test(p) ? `"${p}"` : p);

const DESCRIBE = {
  talk: 'cli.talk',
  ask: 'cli.ask',
  area: 'cli.area',
  show: 'cli.show',
  stop: 'cli.stop',
} as const;

const isState = (v: unknown): v is CliCommandsState => Boolean(v && typeof v === 'object' && typeof (v as CliCommandsState).enabled === 'boolean' && Array.isArray((v as CliCommandsState).commands));

/**
 * Plan R13: commands from a second start (electron/services/cli-commands.js). The switch, the five
 * commands, and how to bind them. On Linux the steps for its desktops; elsewhere one plain line.
 * The text only explains: nothing here changes the desktop's own shortcuts. The commands are written
 * with the installed program's real path (state.program); in development, where there is no such
 * program, with a placeholder instead of a name that would not run.
 */
export function CommandLineGroup({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<CliCommandsState | null>(null);
  const [failed, setFailed] = useState(false);
  const [linux, setLinux] = useState(false);
  const save = useSaveState();

  const load = useCallback(async () => {
    try {
      const result = await ipc.invoke('cli-commands:get-state');
      if (isState(result)) setState(result);
      else setFailed(true);
    } catch {
      setFailed(true);
    }
  }, [ipc]);

  useEffect(() => {
    void load();
    let live = true;
    void Promise.resolve(ipc.invoke('platform:capabilities'))
      .then((caps) => {
        if (live && caps && caps.ok === true) setLinux(caps.os === 'linux');
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ipc, load]);

  const set = async (on: boolean) => {
    save.saving();
    try {
      const result = await ipc.invoke('cli-commands:set-enabled', on);
      if (result && isState(result.state)) setState(result.state);
      if (result?.ok) save.saved();
      else save.failed(cmt('cli.failed'));
    } catch {
      save.failed(cmt('cli.failed'));
    }
  };

  if (!state) {
    return failed ? (
      <Group title={cmt('cli.title')}>
        <p className="nx-set-hint" data-kind="error">
          {cmt('cli.failed')}
        </p>
      </Group>
    ) : null;
  }

  const program = state.program ? typed(state.program) : cmt('cli.program');

  return (
    <Group title={cmt('cli.title')}>
      <Toggle label={cmt('cli.label')} checked={state.enabled} disabled={save.busy} onChange={(on) => void set(on)} hint={cmt('cli.hint')} fold />
      <SaveStatus state={save.state} />
      <ul className="nx-set-hint" data-cli-commands="">
        {state.commands.map((c) => (
          <li key={c.name} data-command={c.name}>
            <code>{`${program} ${c.flag}`}</code> {cmt(DESCRIBE[c.name])}
            {!c.available && ` ${cmt('cli.notHere')}`}
          </li>
        ))}
      </ul>
      {linux ? (
        <div data-cli-howto="linux">
          <p className="nx-set-hint">
            <strong>{cmt('cli.linuxTitle')}</strong>
          </p>
          <ul className="nx-set-hint">
            <li>{cmt('cli.linuxGnome')}</li>
            <li>{cmt('cli.linuxKde')}</li>
            <li>{cmt('cli.linuxOther')}</li>
            <li>{cmt('cli.linuxPath')}</li>
          </ul>
        </div>
      ) : (
        <p className="nx-set-hint" data-cli-howto="other">
          <strong>{cmt('cli.otherTitle')}</strong> {cmt('cli.otherBody')}
        </p>
      )}
    </Group>
  );
}
