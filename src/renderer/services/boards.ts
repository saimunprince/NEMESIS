/**
 * Boards on USB (electron/services/boards/service.js, docs/ARDUINO_SENSORS_PLAN.md A5): Settings >
 * Devices > Boards. Main opens only the port the user picks here, keeps every pin read-only until
 * the user allows it, and never lets this page write a pin (only the assistant can, after a yes).
 */
import type { IpcClient } from './ipc';

export type BoardState = 'off' | 'opening' | 'hello' | 'ready' | 'closed' | 'no_hello';

export interface BoardHello {
  board: string;
  sensors: string[];
  pins: string[];
}

export interface BoardView {
  id: string;
  port: string;
  name: string;
  writable: string[];
  state: BoardState;
  connected: boolean;
  /** When the state began (epoch ms): "not connected since 14:02". */
  since: number;
  /** unplugged | port_error | open_failed | port_busy | no_hello | serial_unavailable | '' */
  error: string;
  hello: BoardHello | null;
  readings: Record<string, number | boolean | null>;
  /** When the last values came (epoch ms); 0 = none yet. */
  at: number;
  stale: boolean;
  dropped: number;
}

export interface BoardsStatus {
  ok: true;
  available: boolean;
  enabled: boolean;
  homeAssistant: boolean;
  locked: boolean;
  maxBoards: number;
  staleMs: number;
  boards: BoardView[];
}

export interface BoardPort {
  path: string;
  label: string;
  vendorId: string;
  productId: string;
  inUse: boolean;
}

export type BoardsFail = { ok: false; code: string; message?: string };
export type BoardsEvent = { type: 'changed' } | { type: 'reading'; id: string; readings: Record<string, number | boolean | null>; at: number };

export const boardsStatus = (ipc: IpcClient) => ipc.invoke('boards:status');
export const boardPorts = (ipc: IpcClient) => ipc.invoke('boards:ports');
export const setBoardsEnabled = (ipc: IpcClient, enabled: boolean) => ipc.invoke('boards:set-enabled', { enabled });
export const setBoardsHome = (ipc: IpcClient, enabled: boolean) => ipc.invoke('boards:set-home', { enabled });
export const addBoard = (ipc: IpcClient, port: string, name?: string) => ipc.invoke('boards:add', name ? { port, name } : { port });
export const updateBoard = (ipc: IpcClient, id: string, change: { name?: string; writable?: string[] }) => ipc.invoke('boards:update', { id, ...change });
export const forgetBoard = (ipc: IpcClient, id: string) => ipc.invoke('boards:forget', { id });
export const readBoardNow = (ipc: IpcClient, id: string) => ipc.invoke('boards:read-now', { id });
export const onBoardsEvent = (ipc: IpcClient, fn: (e: BoardsEvent) => void) => ipc.on('boards:event', fn);
