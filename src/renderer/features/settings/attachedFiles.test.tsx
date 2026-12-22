// Plan I11 on the Settings page and in the chat box: "read attached sound files, tables, workbooks and
// slides" is off by default, saves on its own, and only while it is on does the file chooser offer more kinds.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient, type IpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { pickAttachments } from '../../services/attachments';
import { AttachedFilesGroup } from './AttachedFilesGroup';
import { ATTACHED_BN, ATTACHED_EN } from './attachedStrings';
import { useVoiceConfig } from './useVoiceConfig';

afterEach(cleanup);

const BASE = { ok: true, mode: 'custom', provider: 'gemini', models: {}, ready: true, missing: [], attachedFiles: false };

function settingsBridge(start: Record<string, unknown> = {}) {
  let config: Record<string, unknown> = { ...BASE, ...start };
  const fake = fakeBridge({
    'voice-beta:get-config': () => config,
    'voice-beta:save-config': (patch: unknown) => {
      config = { ...config, ...(patch as Record<string, unknown>) };
      return config;
    },
    'pick-and-read-files': [{ name: 'rows.csv', data: '', mimeType: 'text/csv', path: 'D:/docs/rows.csv' }],
  });
  return { ...fake, ipc: createIpcClient(fake.bridge), current: () => config };
}

function Group({ ipc }: { ipc: IpcClient }) {
  const voice = useVoiceConfig(ipc);
  return <AttachedFilesGroup voice={voice} conversationLive={false} />;
}

describe('attached files (plan I11)', () => {
  it('is off by default and the switch saves only `attachedFiles`', async () => {
    const { ipc, invoke, current } = settingsBridge();
    render(<Group ipc={ipc} />);
    const toggle = (await screen.findByRole('checkbox', { name: ATTACHED_EN.label })) as HTMLInputElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(invoke).toHaveBeenCalledWith('voice-beta:save-config', { attachedFiles: true });
    expect(current().attachedFiles).toBe(true);
  });

  it('the file chooser asks for more kinds only while it is on', async () => {
    const off = settingsBridge();
    expect(await pickAttachments(off.ipc, 5)).toEqual({ ok: true, files: [{ name: 'rows.csv', path: 'D:/docs/rows.csv' }] });
    expect(off.invoke).toHaveBeenCalledWith('pick-and-read-files', { anyType: false });
    const on = settingsBridge({ attachedFiles: true });
    await pickAttachments(on.ipc, 5);
    expect(on.invoke).toHaveBeenCalledWith('pick-and-read-files', { anyType: false, more: true });
    // The setting cannot be read: as before.
    const broken = fakeBridge({ 'pick-and-read-files': [] });
    await pickAttachments(createIpcClient(broken.bridge), 5);
    expect(broken.invoke).toHaveBeenCalledWith('pick-and-read-files', { anyType: false });
  });

  it('has every string in Bangla too, and never names the assistant', () => {
    expect(Object.keys(ATTACHED_BN).sort()).toEqual(Object.keys(ATTACHED_EN).sort());
    for (const text of [...Object.values(ATTACHED_EN), ...Object.values(ATTACHED_BN)]) {
      expect(text.trim().length).toBeGreaterThan(0);
      expect(text).not.toMatch(/jarvis|জার্ভিস/i);
    }
  });
});
