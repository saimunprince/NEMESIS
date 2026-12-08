import type { IpcClient } from './ipc';

/** Put text on the clipboard through the app (clipboard-write). True only when the app said it worked. */
export async function copyText(ipc: IpcClient, text: string): Promise<boolean> {
  if (!text) return false;
  const result = await ipc.invoke('clipboard-write', { text });
  return Boolean(result && (result as { success?: boolean }).success === true);
}
