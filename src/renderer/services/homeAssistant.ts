/**
 * Smart home (electron/services/home-assistant.js): the user's own Home Assistant on their
 * network. Every call goes to the main process, which keeps the address and the access token in
 * the encrypted key store, applies the user's allowlist, and asks on the approval banner before a
 * lock, alarm, cover, heating or scene is changed.
 *
 * The channels are typed here until the app's IPC table (types/ipc.ts) carries them.
 */
import { useEffect, useState } from 'react';
import type { IpcClient } from './ipc';

export type HomeMode = 'off' | 'read' | 'control' | 'approve';
export type HomeRisk = 'safe' | 'approve' | 'read';

export interface HomeAllow {
  domains: Record<string, HomeMode>;
  areas: string[];
  entities: string[];
}

export interface HomeStatus {
  ok: true;
  locked: boolean;
  secure: boolean;
  busy: boolean;
  configured: boolean;
  url: string;
  hasToken: boolean;
  /** Neither https nor a home-network address: the token would cross the internet unencrypted. */
  urlWarning: boolean;
  https: boolean;
  allow: HomeAllow;
  domains: Record<string, { risk: HomeRisk; modes: HomeMode[] }>;
}

export interface HomeTest {
  ok: true;
  version: string;
  locationName: string;
  total: number;
  visible: number;
  /** null = Home Assistant could not name the areas. */
  areas: string[] | null;
  entities: { id: string; name: string; domain: string; area: string }[];
  more: number;
}

export interface HomeEntity {
  id: string;
  name: string;
  domain: string;
  kind: string;
  area: string;
  state: string;
  info: Record<string, string | number | boolean>;
  mode: HomeMode;
}

export type HomeFail = { ok: false; code: string; message?: string };
export type HomeEvent = { type: 'busy'; busy: boolean } | { type: 'changed' };

type Invoke = (channel: string, args?: unknown) => Promise<unknown>;
type Listen = (channel: string, cb: (payload: unknown) => void) => () => void;
const invokeOf = (ipc: IpcClient) => ipc.invoke as unknown as Invoke;

function asFail(res: unknown): HomeFail {
  const r = (res && typeof res === 'object' ? res : {}) as { code?: unknown; message?: unknown };
  return {
    ok: false,
    code: typeof r.code === 'string' && r.code ? r.code : 'failed',
    ...(typeof r.message === 'string' && r.message ? { message: r.message } : null),
  };
}

const isOk = (res: unknown): boolean => Boolean(res && typeof res === 'object' && (res as { ok?: unknown }).ok === true);
const isStatus = (res: unknown): res is HomeStatus => isOk(res) && Boolean((res as HomeStatus).allow) && typeof (res as HomeStatus).configured === 'boolean';

export async function homeStatus(ipc: IpcClient): Promise<HomeStatus | HomeFail> {
  const res = await invokeOf(ipc)('home:status');
  return isStatus(res) ? res : asFail(res);
}

export async function setHomeConnection(ipc: IpcClient, url: string, token?: string): Promise<HomeStatus | HomeFail> {
  const res = await invokeOf(ipc)('home:set-connection', { url, ...(token ? { token } : null) });
  return isStatus(res) ? res : asFail(res);
}

export async function forgetHome(ipc: IpcClient): Promise<HomeStatus | HomeFail> {
  const res = await invokeOf(ipc)('home:forget');
  return isStatus(res) ? res : asFail(res);
}

export async function setHomeAllow(ipc: IpcClient, change: Partial<HomeAllow>): Promise<HomeStatus | HomeFail> {
  const res = await invokeOf(ipc)('home:set-allow', change);
  return isStatus(res) ? res : asFail(res);
}

export async function testHome(ipc: IpcClient): Promise<HomeTest | HomeFail> {
  const res = await invokeOf(ipc)('home:test');
  return isOk(res) && Array.isArray((res as HomeTest).entities) ? (res as HomeTest) : asFail(res);
}

export async function homeState(
  ipc: IpcClient,
  args: { query?: string; area?: string; domain?: string; entity?: string; max?: number },
): Promise<{ ok: true; entities: HomeEntity[]; matched: number; visible: number; areasKnown: boolean } | HomeFail> {
  const res = await invokeOf(ipc)('home:state', args);
  if (isOk(res) && Array.isArray((res as { entities?: unknown }).entities)) return res as { ok: true; entities: HomeEntity[]; matched: number; visible: number; areasKnown: boolean };
  return asFail(res);
}

export async function homeAction(
  ipc: IpcClient,
  args: { entity: string; action: string; value?: number; option?: string },
): Promise<{ ok: true; done: true; entity: HomeEntity | null; approved: boolean } | HomeFail> {
  const res = await invokeOf(ipc)('home:action', args);
  return isOk(res) ? (res as { ok: true; done: true; entity: HomeEntity | null; approved: boolean }) : asFail(res);
}

export function onHomeEvent(ipc: IpcClient, cb: (event: HomeEvent) => void): () => void {
  return (ipc.on as unknown as Listen)('home:event', (payload) => {
    const e = payload as HomeEvent;
    if (e && typeof e === 'object' && (e.type === 'busy' || e.type === 'changed')) cb(e);
  });
}

/** Is Jarvis talking to Home Assistant right now (for the privacy strip)? Asks once, then follows main's events. */
export function useHomeBusy(ipc: IpcClient): boolean {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void homeStatus(ipc).then((res) => {
      if (live && res.ok) setBusy(res.busy === true);
    });
    const off = onHomeEvent(ipc, (e) => {
      if (e.type === 'busy') setBusy(e.busy === true);
    });
    return () => {
      live = false;
      off();
    };
  }, [ipc]);
  return busy;
}
