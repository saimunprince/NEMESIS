import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../../services/ipc';
import { fakeBridge } from '../../../test/fakes';
import { onUiCommand, type UiCommand } from '../../../services/uiCommands';
import { browserPanelMounted, openBrowserOverlays, overlayId, resetBrowserOverlaysForTests, setBrowserOverlay } from '../../../services/browser/overlay';
import { Dialog } from '../../../components/Dialog';
import { ApprovalBanner } from '../../approval/ApprovalBanner';
import { BrowserPanel } from '../../browser/BrowserPanel';
import { browserError } from '../../browser/strings';
import { enBrowser } from '../../../i18n/en-browser';
import { bnBrowser } from '../../../i18n/bn-browser';
import { GEOMAP_PANEL_TYPE, LEGACY_GEOMAP_PANEL_TYPE } from '../../geomap/panelType';
import { panelDefinition, panelTypes, type PanelContext } from '../registry';
import { registerBuiltInPanels } from './index';
import { browserPanel, isFirstBrowserPanel, restoreBrowserPanel, serializeBrowserPanel } from './BrowserWorkspacePanel';
import { en } from '../../../i18n/en';
import { mapPanel, restoreMapPanel, serializeMapPanel } from './MapWorkspacePanel';

// No WebGL in jsdom: a MapLibre stand-in (the not-configured state never builds a map anyway).
vi.mock('maplibre-gl', () => ({
  Map: class { on() { return this; } addControl() { return this; } remove() {} },
  Marker: class {},
  Popup: class {},
  NavigationControl: class {},
  ScaleControl: class {},
  setWorkerUrl: () => {},
  default: {},
}));

afterEach(() => resetBrowserOverlaysForTests());

describe('browser and map panels in the hub registry', () => {
  it('registers real browser and map panels (not placeholders), and opens a saved geomap panel as the map', () => {
    registerBuiltInPanels();
    const browser = panelDefinition('browser')!;
    const map = panelDefinition('map')!;
    expect(browser.placeholder).toBeFalsy();
    expect(map.placeholder).toBeFalsy();
    expect(browser.title).toBe('ws.panel.browser');
    expect(map.title).toBe('ws.panel.map');
    expect(GEOMAP_PANEL_TYPE).toBe('map');
    // The old name resolves to the same definition, and is not offered twice in "add panel".
    expect(panelDefinition(LEGACY_GEOMAP_PANEL_TYPE)).toBe(map);
    expect(panelTypes().map((d) => d.type)).not.toContain('geomap');
    expect(panelTypes().filter((d) => d.type === 'map')).toHaveLength(1);
  });

  it('browser panel state: only an http(s) first address is kept; damaged input never throws', () => {
    expect(restoreBrowserPanel({ initialUrl: 'https://example.com/ev' })).toEqual({ initialUrl: 'https://example.com/ev' });
    expect(restoreBrowserPanel({ url: 'http://example.org' })).toEqual({ initialUrl: 'http://example.org' });
    expect(restoreBrowserPanel({ initialUrl: 'javascript:alert(1)' })).toEqual({ initialUrl: '' });
    expect(restoreBrowserPanel({ initialUrl: 'file:///etc/passwd' })).toEqual({ initialUrl: '' });
    for (const bad of [null, undefined, 7, 'x', [], { initialUrl: 5 }]) expect(restoreBrowserPanel(bad)).toEqual({ initialUrl: '' });
    expect(serializeBrowserPanel({ initialUrl: 'https://a.example/' })).toEqual({ initialUrl: 'https://a.example/' });
    expect(serializeBrowserPanel({ initialUrl: '' })).toEqual({});
    expect(restoreBrowserPanel(serializeBrowserPanel({ initialUrl: 'https://x.example/p?q=1' }))).toEqual({ initialUrl: 'https://x.example/p?q=1' });
  });

  it('map panel state: reads the legacy shapes (center as [lat, lng], a geo:map-get row) and round-trips', () => {
    const legacy = restoreMapPanel({ center: [23.7, 90.4], zoom: 9, markers: [{ lat: 23.8, lng: 90.41, label: 'Dhaka' }] });
    expect(legacy.center).toEqual({ lat: 23.7, lng: 90.4 });
    expect(legacy.zoom).toBe(9);
    expect(legacy.markers[0].label).toBe('Dhaka');
    const row = restoreMapPanel({ center: { lat: 51.5, lng: -0.12 }, zoom: 11, layers: { markers: [{ lat: 51.5, lng: -0.1, label: 'London' }] } });
    expect(row.markers[0].label).toBe('London');
    expect(restoreMapPanel(serializeMapPanel(row))).toEqual(row);
    expect(restoreMapPanel('garbage').markers).toEqual([]);
    expect(mapPanel.type).toBe('map');
  });

  it('the map panel loads lazily, shows the not-configured state, and its Open Settings goes to Map provider', async () => {
    const b = fakeBridge({
      'geo:status': { ok: true, locked: false, secure: true, configured: false, reason: 'no_key', localOnly: false, provider: 'maptiler', hasKey: false, providers: [], features: { tiles: false, geocode: false, reverse: false, search: false, route: false }, styles: [], attribution: '' },
      'geo:map-get': { ok: true, map: null },
      'geo:locations': { ok: true, locations: [] },
      'geo:routes': { ok: true, routes: [] },
    });
    const ipc = createIpcClient(b.bridge);
    const got: UiCommand[] = [];
    const off = onUiCommand((c) => got.push(c));
    const Body = mapPanel.component;
    const ctx = { ipc, workspaceId: 'w_0000000000000001' } as unknown as PanelContext;
    render(<Body panel={{ id: 'p_0000000000000001', type: 'map' } as never} state={restoreMapPanel({})} save={() => {}} active ctx={ctx} />);
    expect(await screen.findByText('Map not set up', {}, { timeout: 4000 })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(got).toEqual([{ screen: 'settings', part: 'map' }]);
    off();
  });
});

describe('app overlays over the Jarvis Browser', () => {
  const browserAnswers = {
    'browser:restore': { ok: true, workspaceId: null, activeId: null, tabs: [] },
    'browser:list': { ok: true, workspaceId: null, activeId: null, tabs: [] },
    'browser:new-tab': { ok: true, tab: null },
    'browser:set-view': { ok: true, shown: true },
    'browser:overlay': { ok: true, hidden: true },
  };
  const overlayCalls = (invoke: ReturnType<typeof fakeBridge>['invoke']) => invoke.mock.calls.filter((c) => c[0] === 'browser:overlay').map((c) => c[1] as { open: boolean; id: string });

  it('ids fit the handler pattern', () => {
    expect(overlayId('approval', ':r1:')).toBe('approval::r1:');
    expect(overlayId('Ws Menu!', '«x»')).toBe('wsmenu:x');
    expect(overlayId('', '')).toBe('overlay');
    expect(overlayId('a'.repeat(60), 'b'.repeat(60)).length).toBeLessThanOrEqual(40);
    expect(/^[a-z0-9:_-]{1,40}$/i.test(overlayId('dialog', ':R5abc:'))).toBe(true);
  });

  it('sends nothing without a browser panel; sends what is open once one mounts; closes on close', () => {
    const b = fakeBridge(browserAnswers);
    const ipc = createIpcClient(b.bridge);
    setBrowserOverlay('menu-a', true);
    expect(overlayCalls(b.invoke)).toEqual([]);
    const unmount = browserPanelMounted(ipc);
    expect(overlayCalls(b.invoke)).toEqual([{ open: true, id: 'menu-a' }]);
    setBrowserOverlay('menu-a', true); // no repeat
    setBrowserOverlay('menu-a', false);
    expect(overlayCalls(b.invoke)).toEqual([{ open: true, id: 'menu-a' }, { open: false, id: 'menu-a' }]);
    unmount();
    expect(openBrowserOverlays()).toEqual([]);
  });

  it('the approval banner hides the browser page while a question is open', async () => {
    const b = fakeBridge({ ...browserAnswers, 'voice-beta:approve-answer': { ok: true, delivered: true } });
    const ipc = createIpcClient(b.bridge);
    render(
      <>
        <BrowserPanel ipc={ipc} />
        <ApprovalBanner ipc={ipc} />
      </>,
    );
    await waitFor(() => expect(b.invoke).toHaveBeenCalledWith('browser:set-view', expect.anything()));
    act(() => b.emit('voice-beta:approve', { id: 'q1', summary: 'Delete the folder Old photos', timeoutSecs: 60 }));
    const opened = overlayCalls(b.invoke).find((c) => c.open && c.id.startsWith('approval'));
    expect(opened).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(overlayCalls(b.invoke)).toContainEqual({ open: false, id: opened!.id }));
  });

  it('a dialog hides the page while it is open and gives it back when it closes', async () => {
    const b = fakeBridge(browserAnswers);
    const ipc = createIpcClient(b.bridge);
    const off = browserPanelMounted(ipc);
    const view = render(<Dialog titleId="t1" title="Feedback" onClose={() => {}}><p>hi</p></Dialog>);
    const opened = overlayCalls(b.invoke).find((c) => c.open && c.id.startsWith('dialog'));
    expect(opened).toBeTruthy();
    view.unmount();
    expect(overlayCalls(b.invoke)).toContainEqual({ open: false, id: opened!.id });
    off();
  });
});

describe('browser panel words', () => {
  it('Bangla has every browser key, and refusal codes read as words', () => {
    expect(Object.keys(bnBrowser).sort()).toEqual(Object.keys(enBrowser).sort());
    for (const v of Object.values(bnBrowser)) expect(v.trim().length).toBeGreaterThan(0);
    expect(browserError('dns_failed')).toBe('That site could not be found.');
    expect(browserError('nonsense_code', 'fallback')).toBe('fallback');
    expect(browserError(undefined)).toBe('That did not work.');
  });
});

describe('Phase H: one browser panel per workspace', () => {
  const panel = (id: string, position: number, type = 'browser') => ({ id, workspaceId: 'w_0000000000000001', type, title: '', position, state: {}, createdAt: 1, updatedAt: 1 });

  it('only the first browser panel (lowest position) is the browser', () => {
    const list = [panel('p_b', 2), panel('p_v', 0, 'visual'), panel('p_a', 1)];
    expect(isFirstBrowserPanel({ id: 'p_a' }, list)).toBe(true);
    expect(isFirstBrowserPanel({ id: 'p_b' }, list)).toBe(false);
    expect(isFirstBrowserPanel({ id: 'p_x' }, undefined)).toBe(true);
  });

  it('a second browser panel (saved before the rule) shows a note and never places the page', () => {
    const b = fakeBridge({ 'browser:restore': { ok: true, workspaceId: 'w_0000000000000001', activeId: null, tabs: [] } });
    const ipc = createIpcClient(b.bridge);
    const panels = [panel('p_a', 0), panel('p_b', 1)];
    const ctx = { ipc, workspaceId: 'w_0000000000000001', panels } as unknown as PanelContext;
    const Body = browserPanel.component;
    render(<Body panel={panels[1] as never} state={{ initialUrl: '' }} save={() => {}} active ctx={ctx} />);
    expect(screen.getByTestId('browser-panel-duplicate').textContent).toBe(en['ws.browserOnce']);
    expect(b.invoke.mock.calls.some((c) => c[0] === 'browser:set-view' || c[0] === 'browser:restore')).toBe(false);
  });
});
