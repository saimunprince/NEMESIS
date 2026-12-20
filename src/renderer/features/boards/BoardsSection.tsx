import { useCallback, useEffect, useId, useState } from 'react';
import { Select } from '../../components/Select';
import type { IpcClient } from '../../services/ipc';
import {
  addBoard,
  boardPorts,
  boardsStatus,
  forgetBoard,
  onBoardsEvent,
  readBoardNow,
  setBoardsEnabled,
  setBoardsHome,
  updateBoard,
  type BoardPort,
  type BoardsStatus,
  type BoardView,
} from '../../services/boards';
import { assistantName, dateFormat, t, type MessageKey } from '../../i18n';
import { LoadError, Loading, SaveStatus, Section, Toggle, useSaveState } from '../settings/ui';
import '../settings/devices.css';
import '../../styles/boards.css';

/**
 * Settings > Devices > Boards (docs/ARDUINO_SENSORS_PLAN.md A5, A6): switch boards on USB on, pick
 * the port of a board (only that port is ever opened), see its live values, and choose which of its
 * pins the assistant may switch. Every pin is read-only until ticked here; even then the assistant
 * asks on screen every time. Nothing on this page writes a pin. Everything shown is main's state.
 */

const bx = (key: MessageKey, vars?: Record<string, string | number>) => t(key, { name: assistantName(), ...vars });

const ERROR_KEYS = new Set(['locked', 'port_missing', 'port_in_use', 'port_invalid', 'too_many', 'write_failed', 'serial_unavailable', 'list_failed', 'not_connected', 'unknown_board', 'pins_invalid', 'bad_request']);
export function boardsError(r: { code?: string } | null | undefined): string {
  const code = r?.code ?? '';
  return bx((ERROR_KEYS.has(code) ? `boards.err.${code}` : 'boards.err.failed') as MessageKey);
}

const timeFmt = dateFormat({ hour: 'numeric', minute: '2-digit' });
const clock = (at: number) => (at ? timeFmt.format(at) : '');

function stateLine(b: BoardView): string {
  if (b.state === 'closed') return bx('boards.state.closed', { time: clock(b.since) });
  if (b.state === 'ready' || b.state === 'opening' || b.state === 'hello' || b.state === 'no_hello' || b.state === 'off') return bx(`boards.state.${b.state}` as MessageKey);
  return b.state;
}

const WHY = new Set(['unplugged', 'port_busy', 'open_failed', 'port_error', 'serial_unavailable']);

function showValue(v: number | boolean | null): string {
  if (v === null) return bx('boards.notRead');
  if (typeof v === 'boolean') return v ? '1' : '0';
  return String(v);
}

export function BoardsSection({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<BoardsStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const act = useSaveState();

  const load = useCallback(async () => {
    const res = await boardsStatus(ipc);
    if (res.ok) {
      setState(res);
      setLoadError(null);
    } else setLoadError(boardsError(res));
  }, [ipc]);

  useEffect(() => {
    void load();
    return onBoardsEvent(ipc, (e) => {
      if (e.type === 'changed') void load();
      else if (e.type === 'reading')
        setState((s) => (s ? { ...s, boards: s.boards.map((b) => (b.id === e.id ? { ...b, readings: { ...e.readings }, at: e.at, stale: false } : b)) } : s));
    });
  }, [ipc, load]);

  const apply = async (p: Promise<BoardsStatus | { ok: false; code?: string }>, note = bx('boards.saved')) => {
    act.saving();
    const res = await p;
    if (res.ok) {
      setState(res);
      act.saved(note);
      return true;
    }
    act.failed(boardsError(res));
    return false;
  };

  return (
    <Section id="nx-set-boards" title={bx('boards.title')} intro={bx('boards.intro')}>
      {!state && !loadError && <Loading what={bx('boards.title')} />}
      {loadError && !state && <LoadError text={loadError} onRetry={() => void load()} />}
      {state?.locked && <p className="nx-set-empty">{bx('boards.locked')}</p>}
      {state && !state.locked && (
        <>
          <div className="nx-set-group">
            {!state.available && (
              <p className="nx-set-hint" data-kind="error" role="note">
                {bx('boards.unavailable')}
              </p>
            )}
            <Toggle
              label={bx('boards.enable')}
              checked={state.enabled}
              disabled={act.busy || (!state.available && !state.enabled)}
              hint={bx('boards.enableHint')}
              onChange={(on) => void apply(setBoardsEnabled(ipc, on))}
            />
            <SaveStatus state={act.state} />
          </div>
          {state.enabled && (
            <>
              <AddBoard ipc={ipc} state={state} onStatus={setState} />
              {state.boards.length === 0 ? (
                <p className="nx-set-empty">{bx('boards.none')}</p>
              ) : (
                <ul className="nx-device-list nx-boards-list">
                  {state.boards.map((b) => (
                    <BoardCard key={b.id} ipc={ipc} board={b} onStatus={setState} />
                  ))}
                </ul>
              )}
              <div className="nx-set-group">
                <h4 className="nx-micro nx-set-group-title">{bx('boards.home')}</h4>
                <Toggle label={bx('boards.homeToggle')} checked={state.homeAssistant} disabled={act.busy} hint={bx('boards.homeHint')} onChange={(on) => void apply(setBoardsHome(ipc, on))} />
              </div>
            </>
          )}
        </>
      )}
    </Section>
  );
}

function AddBoard({ ipc, state, onStatus }: { ipc: IpcClient; state: BoardsStatus; onStatus: (s: BoardsStatus) => void }) {
  const [ports, setPorts] = useState<BoardPort[] | null>(null);
  const [port, setPort] = useState('');
  const [name, setName] = useState('');
  const act = useSaveState();
  const ids = useId();

  const look = useCallback(async () => {
    const res = await boardPorts(ipc);
    if (res.ok) {
      setPorts(res.ports);
      setPort((p) => (res.ports.some((x) => x.path === p && !x.inUse) ? p : ''));
    } else {
      setPorts([]);
      act.failed(boardsError(res));
    }
  }, [ipc, act]);

  useEffect(() => {
    void look();
    // Only when the boards change (one added or forgotten), not on every value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipc, state.boards.length]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!port) return;
    act.saving();
    const res = await addBoard(ipc, port, name.trim() || undefined);
    if (res.ok) {
      onStatus(res);
      setPort('');
      setName('');
      act.saved(bx('boards.added'));
    } else act.failed(boardsError(res));
  };

  const full = state.boards.length >= state.maxBoards;
  const options = [{ value: '', label: bx('boards.portNone') }, ...(ports ?? []).map((p) => ({ value: p.path, label: p.inUse ? bx('boards.portInUse', { port: p.label }) : p.label, disabled: p.inUse }))];
  return (
    <form className="nx-set-group nx-set-form" onSubmit={(e) => void add(e)} noValidate>
      <h4 className="nx-micro nx-set-group-title">{bx('boards.add')}</h4>
      <label className="nx-set-label" id={`${ids}-port-label`} htmlFor={`${ids}-port`}>
        {bx('boards.port')}
      </label>
      <div className="nx-set-inline">
        <Select id={`${ids}-port`} aria-labelledby={`${ids}-port-label`} value={port} onChange={setPort} options={options} disabled={act.busy || full || !ports?.length} />
        <button type="button" className="nx-btn nx-btn-small" disabled={act.busy} onClick={() => void look()}>
          {bx('boards.portRefresh')}
        </button>
      </div>
      {ports && ports.length === 0 && <p className="nx-set-hint">{bx('boards.portEmpty')}</p>}
      <p className="nx-set-hint">{bx('boards.portHint')}</p>
      <label className="nx-set-label" htmlFor={`${ids}-name`}>
        {bx('boards.nameLabel')}
      </label>
      <input id={`${ids}-name`} className="nx-input" type="text" maxLength={40} autoComplete="off" placeholder={bx('boards.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />
      {full && <p className="nx-set-hint">{bx('boards.err.too_many')}</p>}
      <div className="nx-row-buttons">
        <button type="submit" className="nx-btn nx-btn-primary" disabled={act.busy || !port || full}>
          {bx('boards.addButton')}
        </button>
      </div>
      <SaveStatus state={act.state} />
    </form>
  );
}

function BoardCard({ ipc, board, onStatus }: { ipc: IpcClient; board: BoardView; onStatus: (s: BoardsStatus) => void }) {
  const [name, setName] = useState(board.name);
  const [asking, setAsking] = useState(false);
  const act = useSaveState();
  const ids = useId();

  useEffect(() => setName(board.name), [board.name]);

  const run = async (p: Promise<BoardsStatus | { ok: false; code?: string }>, note = bx('boards.saved')) => {
    act.saving();
    const res = await p;
    if (res.ok) {
      onStatus(res);
      act.saved(note);
    } else act.failed(boardsError(res));
  };

  const togglePin = (pin: string, on: boolean) => {
    const next = on ? [...board.writable, pin] : board.writable.filter((p) => p !== pin);
    void run(updateBoard(ipc, board.id, { writable: next }));
  };

  const readNow = async () => {
    act.saving();
    const res = await readBoardNow(ipc, board.id);
    if (res.ok) act.reset();
    else act.failed(boardsError(res));
  };

  const pins = board.hello?.pins ?? [];
  const values = Object.entries(board.readings);
  const tone = board.connected ? 'good' : board.state === 'closed' || board.state === 'no_hello' ? 'bad' : 'off';
  return (
    <li className="nx-device nx-board" data-board={board.id}>
      <div className="nx-device-head">
        <strong className="nx-device-name">{board.name}</strong>
        <span className="nx-set-hint">{board.port}</span>
      </div>
      <p className="nx-set-current" data-tone={tone} role="status" aria-live="polite">
        {stateLine(board)}
      </p>
      {board.error && WHY.has(board.error) && board.state !== 'ready' && <p className="nx-set-hint">{bx(`boards.why.${board.error}` as MessageKey)}</p>}
      {board.hello && <p className="nx-set-hint">{bx('boards.calls', { board: board.hello.board })}</p>}

      <h5 className="nx-micro nx-set-group-title">{bx('boards.values')}</h5>
      {values.length === 0 ? (
        <p className="nx-set-empty">{bx('boards.noValues')}</p>
      ) : (
        <dl className="nx-board-values">
          {values.map(([k, v]) => (
            <div key={k} className="nx-board-value">
              <dt>{k}</dt>
              <dd>{showValue(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      {board.at > 0 && <p className="nx-set-hint">{bx('boards.updated', { time: clock(board.at) })}</p>}
      {board.stale && <p className="nx-set-hint" data-kind="error">{bx('boards.stale')}</p>}
      {board.dropped > 0 && <p className="nx-set-hint">{bx('boards.dropped', { count: board.dropped })}</p>}
      <div className="nx-row-buttons">
        <button type="button" className="nx-btn nx-btn-small" disabled={act.busy || !board.connected} onClick={() => void readNow()}>
          {bx('boards.readNow')}
        </button>
      </div>

      <h5 className="nx-micro nx-set-group-title">{bx('boards.pins')}</h5>
      <p className="nx-set-hint">{bx('boards.pinsHint')}</p>
      {!board.hello ? (
        <p className="nx-set-empty">{bx('boards.pinsWait')}</p>
      ) : pins.length === 0 ? (
        <p className="nx-set-empty">{bx('boards.pinsNone')}</p>
      ) : (
        <div className="nx-device-perms">
          {pins.map((pin) => (
            <Toggle key={pin} label={bx('boards.pinLabel', { pin })} checked={board.writable.includes(pin)} disabled={act.busy} onChange={(on) => togglePin(pin, on)} />
          ))}
        </div>
      )}

      <form
        className="nx-set-inline"
        onSubmit={(e) => {
          e.preventDefault();
          void run(updateBoard(ipc, board.id, { name: name.trim() }));
        }}
      >
        <label className="nx-set-label" htmlFor={`${ids}-name`}>
          {bx('boards.rename')}
        </label>
        <input id={`${ids}-name`} className="nx-input" type="text" maxLength={40} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="nx-btn nx-btn-small" disabled={act.busy || !name.trim() || name.trim() === board.name}>
          {bx('boards.renameSave')}
        </button>
      </form>

      {!asking ? (
        <div className="nx-row-buttons">
          <button type="button" className="nx-btn nx-btn-small nx-btn-danger" disabled={act.busy} onClick={() => setAsking(true)}>
            {bx('boards.forget')}
          </button>
        </div>
      ) : (
        <div className="nx-device-confirm" role="group" aria-label={bx('boards.forget')}>
          <p>{bx('boards.forgetAsk', { board: board.name })}</p>
          <div className="nx-row-buttons">
            <button type="button" className="nx-btn nx-btn-small nx-btn-danger" disabled={act.busy} onClick={() => void run(forgetBoard(ipc, board.id), bx('boards.forgotten'))}>
              {bx('boards.forgetYes')}
            </button>
            <button type="button" className="nx-btn nx-btn-small" disabled={act.busy} onClick={() => setAsking(false)}>
              {bx('boards.forgetNo')}
            </button>
          </div>
        </div>
      )}
      <SaveStatus state={act.state} />
    </li>
  );
}
