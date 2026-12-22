/**
 * Messages the voice engine (jarvis-voice) sends to the app over the WebRTC data channel as RTVI
 * "server messages". Source: jarvis_voice/agent_service.py `_deliver`, bridge.py, errors.py
 * `describe`, pipeline.py, clip_ears.py, tts_gemini.py.
 */

export interface ActivityWorking {
  type: 'jarvis-activity';
  state: 'working';
  id: string;
  tool: string;
  label: string;
  /** The call's arguments, shortened by the engine (agent.py tool_args). */
  args?: unknown;
}

export interface ActivityStepDone {
  type: 'jarvis-activity';
  state: 'step_done';
  id: string;
  ok: boolean;
  ms?: number;
  /** The tool's output or failure reason, shortened by the engine (agent_service.py tool_end). */
  output?: unknown;
}

export interface ActivityIdle {
  type: 'jarvis-activity';
  state: 'idle';
  aborted?: boolean;
  steps?: number;
}

export interface ActivityBackground {
  type: 'jarvis-activity';
  state: 'background';
  count: number;
  label: string;
}

export interface EngineErrorMessage {
  type: 'jarvis-error';
  code: string;
  part?: string;
  provider?: string;
  permanent?: boolean;
  fatal?: boolean;
  detail?: string;
}

export interface ToolCallMessage {
  type: 'jarvis-tool-call';
  id: string;
  name: string;
  args?: unknown;
}

export type EngineMessage =
  | ActivityWorking
  | ActivityStepDone
  | ActivityIdle
  | ActivityBackground
  | EngineErrorMessage
  | ToolCallMessage
  | { type: 'jarvis-thinking'; text: string }
  | { type: 'jarvis-floor'; state: 'quiet'; why?: string }
  | { type: 'jarvis-idle' }
  | { type: 'jarvis-unheard'; code?: string }
  | { type: 'jarvis-latency'; ms: number }
  | { type: 'jarvis-speed'; total_ms: number; from: string; parts: Record<string, number>; tools_ms: number }
  | { type: 'jarvis-voice'; voice?: string; why?: string }
  | InterpreterMessage
  | DocumentMessage;

/**
 * A Word / Excel / PowerPoint file the brain made or changed (jarvis_voice/documents.py via
 * agent_service.py `_deliver` "document"). Checked again by services/docFiles.ts asMadeFile.
 */
export interface DocumentMessage {
  type: 'jarvis-document';
  action?: string;
  kind?: string;
  name?: string;
  path?: string;
  size?: number;
}

/**
 * Live interpreter (jarvis_voice/interpreter.py): switched on / off (why: user | voice | stopped |
 * ended), one translated line (`heard` → `text`, spoken in `to`), or a line that was not translated.
 */
export interface InterpreterMessage {
  type: 'jarvis-interpreter';
  state: 'on' | 'off' | 'line' | 'failed';
  why?: string;
  heard?: string;
  text?: string;
  to?: 'bn' | 'en';
  code?: string;
}

const KNOWN = new Set([
  'jarvis-activity',
  'jarvis-error',
  'jarvis-tool-call',
  'jarvis-thinking',
  'jarvis-floor',
  'jarvis-idle',
  'jarvis-unheard',
  'jarvis-latency',
  'jarvis-speed',
  'jarvis-voice',
  'jarvis-interpreter',
  'jarvis-document',
]);

/** Narrow an unknown server message to one this interface understands (anything else → null). */
export function asEngineMessage(data: unknown): EngineMessage | null {
  if (!data || typeof data !== 'object') return null;
  const type = (data as { type?: unknown }).type;
  if (typeof type !== 'string' || !KNOWN.has(type)) return null;
  return data as EngineMessage;
}
