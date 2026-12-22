/**
 * The app-tool registry: which tools the brain is offered, and running one call safely.
 * `run` never throws and never takes longer than the time-out: the engine waits for the answer.
 */
import type { IpcClient } from '../ipc';
import type { FetchLike } from '../engine';
import type { ToolContext, ToolDefinition, ToolResult, ToolSpec } from './types';
import { validateArgs } from './validate';
import { withName } from '../../i18n/name';
import { correctMemory, remember } from './remember';
import { recall } from './recall';
import { pastConversations } from './pastConversations';
import { forget } from './forget';
import { followUp } from './followUp';
import { manageNotes } from './notes';
import { manageTasks } from './todos';
import { webSearch } from './webSearch';
import { takeScreenshot } from './screenshot';
import { lookAtCamera } from './camera';
import { clipboardRead, clipboardWrite } from './clipboard';
import { sendNotification } from './notification';
import { mediaControl, playMedia } from './media';
import { showVisual } from './visual';
import { openInfoPanel } from './infoPanel';
import { showScreen } from './screen';
import { operateApp } from './operateApp';
import { manageRoutines, watchPage } from './routines';
import { contextReminder } from './contextReminder';
import { interpreterMode } from './interpreterMode';
import { MAIL_TOOLS } from './mail';
import { MAIL_ASSIST_TOOLS } from './mailAssist';
import { quietMode } from './quiet';
import { changeLook } from './look';
import { switchCharacter } from './character';
import { searchMyDocuments } from './myDocuments';
import { HOME_TOOLS } from './home';
import { NOTIFICATION_TOOLS } from './notifications';
import { quickCommand } from './quick';
import { saveSkill } from './skills';
import { showCard } from './cards';

export const ALL_TOOLS: readonly ToolSpec[] = [
  remember,
  recall,
  pastConversations,
  forget,
  correctMemory,
  followUp,
  manageNotes,
  manageTasks,
  webSearch,
  takeScreenshot,
  lookAtCamera,
  clipboardRead,
  clipboardWrite,
  sendNotification,
  playMedia,
  mediaControl,
  showVisual,
  showCard,
  openInfoPanel,
  showScreen,
  operateApp,
  manageRoutines,
  watchPage,
  saveSkill,
  contextReminder,
  interpreterMode,
  ...MAIL_TOOLS,
  ...MAIL_ASSIST_TOOLS,
  quietMode,
  changeLook,
  switchCharacter,
  searchMyDocuments,
  ...HOME_TOOLS,
  ...NOTIFICATION_TOOLS,
  quickCommand,
];

/** The engine's own wait is 90 s (bridge.py); answer well before that. */
const DEFAULT_TIMEOUT_MS = 60_000;
const NAME = /^[a-z][a-z0-9_]{1,48}$/;

export interface ToolRegistry {
  /** What goes to the engine in `agent.tools`. */
  definitions(): ToolDefinition[];
  has(name: string): boolean;
  run(name: string, args: unknown): Promise<ToolResult>;
}

export interface RegistryOptions {
  ipc: IpcClient;
  fetchImpl?: FetchLike;
  now?: () => number;
  tools?: readonly ToolSpec[];
  timeoutMs?: number;
}

export function createToolRegistry(options: RegistryOptions): ToolRegistry {
  const tools = new Map((options.tools ?? ALL_TOOLS).map((tool) => [tool.name, tool]));
  const ctx: ToolContext = {
    ipc: options.ipc,
    fetchImpl: options.fetchImpl ?? ((input, init) => fetch(input, init)),
    now: options.now ?? (() => Date.now()),
  };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    definitions() {
      // Plan R9: the descriptions say "Jarvis" for the app; the brain reads the chosen name.
      return [...tools.values()].filter((tool) => tool.offered !== false).map(({ name, description, parameters }) => ({ name, description: withName(description), parameters }));
    },
    has(name) {
      return tools.has(name);
    },
    async run(name, rawArgs) {
      const tool = NAME.test(String(name)) ? tools.get(String(name)) : undefined;
      if (!tool) return { ok: false, text: `${String(name).slice(0, 60)} is not available in this interface yet. Tell the user it did not run.`, summary: 'Not available in this interface yet' };
      let args: Record<string, unknown> = {};
      if (tool.offered !== false) {
        const checked = validateArgs(tool.parameters, rawArgs);
        if (!checked.ok) return { ok: false, text: `${tool.name} was called with bad arguments: ${checked.error}`, summary: 'Bad arguments' };
        args = checked.args;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<ToolResult>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, text: `${tool.name} did not finish in time. Do not retry it right now; tell the user it did not work.`, summary: 'Took too long' }), tool.timeoutMs ?? timeoutMs);
      });
      try {
        const result = await Promise.race([tool.run(args, ctx), timeout]);
        return result && typeof result === 'object' && typeof result.text === 'string' ? result : { ok: false, text: `${tool.name} gave no answer.` };
      } catch (err) {
        return { ok: false, text: `${tool.name} did not work: ${err instanceof Error ? err.message : String(err)}`, summary: 'Failed' };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}
