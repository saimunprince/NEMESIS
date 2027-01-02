import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ErrorBoundary, errorLine } from './ErrorBoundary';
import { PageShell } from './PageShell';
import { setLanguage } from '../i18n';
import { bangla } from '../i18n/bangla';

// A message as bad as it gets: a private path and something shaped like a provider key.
const SECRET = 'cannot read C:\\Users\\someone\\AppData\\secret.json with sk-ant-api03-abcdefghijklmnop';

const quiet = (event: ErrorEvent) => event.preventDefault();

let broken = true;
function Page({ onClose }: { onClose: () => void }) {
  if (broken) throw new TypeError(SECRET);
  return (
    <PageShell id="p-ok" title="Notes" icon="note" onClose={onClose}>
      <p>Page body</p>
    </PageShell>
  );
}

describe('a page that throws while it draws (plan I9)', () => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    broken = true;
    // React also reports a caught error to the console; the test reads the lines, it does not print them.
    logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The test page reports a caught throw as an uncaught one too; it is expected here.
    window.addEventListener('error', quiet);
  });
  afterEach(() => {
    window.removeEventListener('error', quiet);
    logged.mockRestore();
    setLanguage('en');
  });

  it('shows a small "this page failed" page and leaves the rest of the window on screen', () => {
    render(
      <div>
        <p>Home stays</p>
        <ErrorBoundary scope="page:notes" onClose={() => {}}>
          <Page onClose={() => {}} />
        </ErrorBoundary>
      </div>,
    );
    expect(screen.getByText('Home stays')).toBeTruthy();
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('This page failed');
    expect(screen.getByRole('button', { name: 'Reload this page' })).toBeTruthy();
    expect(screen.queryByText('Page body')).toBeNull();
  });

  it('never shows the raw error: no message, path or key on screen', () => {
    render(
      <ErrorBoundary scope="page:notes" onClose={() => {}}>
        <Page onClose={() => {}} />
      </ErrorBoundary>,
    );
    const shown = document.body.textContent ?? '';
    for (const part of ['secret.json', 'C:\\Users', 'sk-ant', 'TypeError', 'cannot read']) expect(shown).not.toContain(part);
  });

  it('writes one line to the console, which the main process copies into the app log', () => {
    render(
      <ErrorBoundary scope="page:notes" onClose={() => {}}>
        <Page onClose={() => {}} />
      </ErrorBoundary>,
    );
    const lines = (logged.mock.calls as unknown[][]).map((call) => String(call[0])).filter((line) => line.startsWith('[PageError]'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('scope=page:notes TypeError: cannot read');
    expect(lines[0]).not.toContain('\n');
  });

  it('Reload mounts the page again, and Close closes it', () => {
    const onClose = vi.fn();
    render(
      <ErrorBoundary scope="page:notes" onClose={onClose}>
        <Page onClose={onClose} />
      </ErrorBoundary>,
    );
    // Still broken: the panel comes back instead of a blank window.
    fireEvent.click(screen.getByRole('button', { name: 'Reload this page' }));
    expect(screen.getByRole('dialog').textContent).toContain('This page failed');
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reload this page' }));
    expect(screen.getByText('Page body')).toBeTruthy();
    expect(screen.queryByText('This page failed')).toBeNull();

    broken = true;
    render(
      <ErrorBoundary scope="page:other" onClose={onClose}>
        <Page onClose={onClose} />
      </ErrorBoundary>,
    );
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a part that is mounted but not on screen shows nothing until it is opened', () => {
    const view = (hidden: boolean) => (
      <ErrorBoundary scope="page:settings" onClose={() => {}} hidden={hidden}>
        <Page onClose={() => {}} />
      </ErrorBoundary>
    );
    const { rerender } = render(view(true));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(view(false));
    expect(screen.getByRole('dialog').textContent).toContain('This page failed');
  });

  it('with no page to close it is the whole window: a panel with "Reload the window"', () => {
    render(
      <ErrorBoundary scope="window">
        <Page onClose={() => {}} />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert').textContent).toContain('This screen failed');
    expect(screen.getByRole('button', { name: 'Reload the window' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is in Bangla in a Bangla interface', () => {
    setLanguage('bn');
    render(
      <ErrorBoundary scope="page:notes" onClose={() => {}}>
        <Page onClose={() => {}} />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('dialog').textContent).toContain(bangla['pageError.title']);
    expect(screen.getByRole('button', { name: bangla['pageError.reload'] })).toBeTruthy();
  });
});

describe('the log line', () => {
  it('is one short line: scope, error name, message, the first frames', () => {
    const line = errorLine('page:status', new RangeError(`bad\nvalue ${'x'.repeat(900)}`), { componentStack: '\n    at Row (a.tsx:1)\n    at List\n    at Page\n    at App' });
    expect(line.startsWith('[PageError] scope=page:status RangeError: bad value xxx')).toBe(true);
    expect(line).toContain(' | at Row (a.tsx:1) < at List < at Page');
    expect(line).not.toContain('at App');
    expect(line.length).toBeLessThan(720);
  });

  it('takes anything thrown, and a scope cannot break the line', () => {
    expect(errorLine('page:x y\n[Fake]', 'just a string')).toBe('[PageError] scope=page:x_y__Fake_ string: just a string');
    expect(errorLine('window', { code: 1 })).toBe('[PageError] scope=window object: ');
  });
});

describe('where the boundaries are', () => {
  it('the main window is wrapped as a whole, and every page of the app has its own', () => {
    const here = fileURLToPath(import.meta.url).replace(/\\/g, '/');
    const renderer = here.slice(0, here.lastIndexOf('/components/'));
    const mainSource = readFileSync(`${renderer}/main.tsx`, 'utf8');
    const appSource = readFileSync(`${renderer}/app/App.tsx`, 'utf8');
    expect(mainSource).toMatch(/<ErrorBoundary scope="window"><App \/><\/ErrorBoundary>/);
    const start = appSource.indexOf('<ErrorBoundary key={page} scope={`page:${page}`} onClose={closePage}>');
    expect(start).toBeGreaterThan(0);
    const block = appSource.slice(start, appSource.indexOf('</ErrorBoundary>', start));
    for (const page of ['world', 'notes', 'todos', 'routines', 'memory', 'skills', 'status', 'character']) expect(block).toContain(`{page === '${page}' && <`);
    // No page is drawn outside a boundary.
    expect(appSource.replace(block, '')).not.toMatch(/\{page === '\w+' && </);
    expect(appSource).toMatch(/<ErrorBoundary scope="page:settings" onClose=\{closeSettings\} hidden=\{!settingsOpen\}>\s*<SettingsView/);
    expect(appSource).toMatch(/<ErrorBoundary key=\{pastOpen\.id\} scope="page:past-chat" onClose=\{\(\) => setPastOpen\(null\)\}>\s*<PastChatView/);
  });
});
