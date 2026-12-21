import { BrowserPanel } from '../../browser/BrowserPanel';
import type { PanelDefinition, PanelProps } from '../registry';

/**
 * The `browser` panel: Jarvis Browser (Phase D) inside a workspace. The tabs themselves are kept by
 * the main process per workspace (browser_tabs, `browser:restore`); this panel's own state is only
 * the address its first tab opens with when the workspace has no tabs yet (e.g. a panel the brain
 * opened with a URL). Mounted = visible: a maximised other panel, another workspace or a closed hub
 * unmounts it, and the page is taken off screen on unmount.
 */
export interface BrowserPanelState {
  initialUrl: string;
}

const MAX_URL = 2048;

export function restoreBrowserPanel(raw: unknown): BrowserPanelState {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const url = typeof o.initialUrl === 'string' ? o.initialUrl : typeof o.url === 'string' ? o.url : '';
  // Only an http(s) address is kept; the main process checks it again (guards.js) before loading.
  const clean = url.trim().slice(0, MAX_URL);
  return { initialUrl: /^https?:\/\/[^\s]+$/i.test(clean) ? clean : '' };
}

export function serializeBrowserPanel(state: BrowserPanelState): Record<string, unknown> {
  const s = restoreBrowserPanel(state);
  return s.initialUrl ? { initialUrl: s.initialUrl } : {};
}

function BrowserWorkspacePanel({ state, ctx }: PanelProps<BrowserPanelState>) {
  return <BrowserPanel workspaceId={ctx.workspaceId} visible initialUrl={state.initialUrl} ipc={ctx.ipc} />;
}

export const browserPanel: PanelDefinition<BrowserPanelState> = {
  type: 'browser',
  title: 'ws.panel.browser',
  icon: 'globe',
  component: BrowserWorkspacePanel,
  serialize: serializeBrowserPanel,
  restore: restoreBrowserPanel,
};
