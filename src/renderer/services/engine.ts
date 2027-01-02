/**
 * Direct calls from this page to the local voice engine (jarvis-voice/server.py), with the address
 * and one-time token that `voice-beta:start` returned. The engine only accepts loopback origins and
 * the token header; nothing here leaves the PC.
 */
export interface EngineEndpoint {
  url: string;
  token: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;

async function post(endpoint: EngineEndpoint, route: string, body: unknown, fetchImpl: FetchLike): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${endpoint.url}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-jarvis-voice-token': endpoint.token },
      body: JSON.stringify(body ?? {}),
      signal: controller.signal,
    });
    return (await response.json().catch(() => ({}))) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function createEngineClient(endpoint: EngineEndpoint, fetchImpl: FetchLike = (input, init) => fetch(input, init)) {
  return {
    /**
     * Stop button: the brain's running work stops, the conversation stays open (/beta/interrupt).
     * `pending`: the typed line this page has seen nothing of yet. The engine then also keeps that line from
     * starting, whether it waits there, is being handed to the brain or has not arrived yet.
     */
    interrupt: (pending?: string) => post(endpoint, '/beta/interrupt', pending ? { pending } : {}, fetchImpl),
    /** Push-to-talk: the user's turn starts / ends (/beta/turn). */
    turn: (state: 'start' | 'end') => post(endpoint, '/beta/turn', { state }, fetchImpl),
    /**
     * Answer to a `jarvis-tool-call` (/beta/tool-result); one optional picture (screenshots).
     * `checked` false = taken but its effect not seen: the engine says it as asked (verify_done.py).
     */
    toolResult: (id: string, ok: boolean, text: string, image?: { data: string; mimeType: string }, checked?: boolean) =>
      post(endpoint, '/beta/tool-result', { id, ok, text, ...(image ? { image } : null), ...(checked === false ? { checked: false } : null) }, fetchImpl),
    /** Awareness: a line for Jarvis to say first, in its own words (/beta/cue). `delivered` is false while the brain is busy. */
    cue: (text: string) => post(endpoint, '/beta/cue', { text }, fetchImpl),
    /** Live interpreter on / off (/beta/interpreter): `{ ok, on, code? }`; code no_session | ptt | no_translator. */
    interpreter: (on: boolean) => post(endpoint, '/beta/interpreter', { on }, fetchImpl),
  };
}

export type EngineClient = ReturnType<typeof createEngineClient>;
