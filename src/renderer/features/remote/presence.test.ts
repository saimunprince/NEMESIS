import { describe, expect, it } from 'vitest';
import { hasEnrolledPhone, presenceOf } from './useRemoteLink';
import type { Chat } from '../../state/chats';

/**
 * Round 3 (outbound data): what this PC says about itself on the account's channel is kept by an
 * outside service. Conversation titles are the first words the user wrote, so they are said only
 * once a phone has been enrolled on this PC, never just because the user signed in.
 */
const chats = [
  { id: 'c1', title: 'My bank login stopped working', messages: [] },
  { id: 'c2', title: 'Doctor visit notes', messages: [] },
] as unknown as Chat[];

describe('what this PC tells the account channel', () => {
  it('says no conversation titles or ids while no phone is enrolled', () => {
    const said = presenceOf('pc-1', 'Windows PC', chats, 'c1', false);
    expect(JSON.stringify(said)).not.toContain('bank');
    expect(JSON.stringify(said)).not.toContain('Doctor');
    expect(said.sessions).toEqual({ activeId: '', list: [] });
    expect(said.role).toBe('desktop');
    expect(said.deviceId).toBe('pc-1');
  });

  it('says them once a phone is enrolled', () => {
    const said = presenceOf('pc-1', 'Windows PC', chats, 'c1', true) as { sessions: { activeId: string; list: { id: string; title: string }[] } };
    expect(said.sessions.activeId).toBe('c1');
    expect(said.sessions.list.map((c) => c.title)).toEqual(['My bank login stopped working', 'Doctor visit notes']);
  });

  it('counts only a phone that is enrolled and not revoked', () => {
    const phone = { deviceId: 'p', name: 'Phone', platform: 'android', permissions: [], createdAt: 1, lastSeen: 1, revoked: false, live: false };
    expect(hasEnrolledPhone({ ok: true, devices: [phone], pending: null, protected: true, readable: true, permissions: [] })).toBe(true);
    expect(hasEnrolledPhone({ ok: true, devices: [{ ...phone, revoked: true }], pending: null, protected: true, readable: true, permissions: [] })).toBe(false);
    expect(hasEnrolledPhone({ ok: true, devices: [], pending: null, protected: true, readable: true, permissions: [] })).toBe(false);
    // A list that could not be read is not a yes.
    expect(hasEnrolledPhone({ success: false, error: 'x' })).toBe(false);
    expect(hasEnrolledPhone(undefined)).toBe(false);
  });
});

describe('Local-only mode and the phone link', () => {
  it('keeps the account channel shut while Local-only mode is on, or when its switch cannot be read', async () => {
    const { localOnlyShuts } = await import('./useRemoteLink');
    expect(localOnlyShuts({ ok: true, on: true })).toBe(true);
    expect(localOnlyShuts({ ok: true, on: false })).toBe(false);
    // No answer about the switch is not a yes to an outside connection.
    expect(localOnlyShuts({ success: false, error: 'x' })).toBe(true);
    expect(localOnlyShuts(undefined)).toBe(true);
  });

  it('the hook asks about the switch before it opens the channel and hears the switch change', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
    const source = readFileSync(`${here.slice(0, here.lastIndexOf('/'))}/useRemoteLink.ts`, 'utf8');
    const check = source.slice(source.indexOf('const check = async'), source.indexOf('new RemoteChannel('));
    expect(check).toContain("if (localOnlyShuts(await ipc.invoke('local-only:get').catch(() => null))) return close();");
    expect(source).toContain('window.addEventListener(LOCAL_ONLY_EVENT');
  });
});
