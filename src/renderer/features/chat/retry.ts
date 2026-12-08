import type { Message } from '../../state/chatMachine';
import { splitAttachments } from '../../services/attachments';

/**
 * Where "Retry" goes and what it sends: under the chat's last reply (or error), the last message
 * the user sent, word for word, as a new message. Null when there is nothing honest to resend:
 * no reply yet, or the last message carried files (their staged copies may be gone).
 */
export function retryTarget(messages: readonly Message[]): { rowId: string; text: string } | null {
  let row: Message | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role === 'user') {
      if (!row) return null;
      const text = m.text.trim();
      if (!text || splitAttachments(m.text).names.length > 0) return null;
      return { rowId: row.id, text };
    }
    // The newest reply or error after the last user message carries the button.
    if (!row && (m.role === 'assistant' || m.role === 'error')) row = m;
  }
  return null;
}
