import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { readRoute } from './route';
import { inline, Markdown, parseBlocks, videoEmbed } from './markdown';
import { InfoPanelWindow } from './InfoPanelWindow';
import { BrowserWindowPage, cleanAddress } from './BrowserWindowPage';
import { ClipboardOffer, AUTO_HIDE_MS } from '../clipboard/ClipboardOffer';
import { StatusPage } from '../status/StatusPage';
import { ago, kindBadge, providerRows, securityDetails, toMs } from '../status/logic';

describe('window routes', () => {
  it('reads the mode main.js puts in the address', () => {
    expect(readRoute({ search: '', hash: '' })).toEqual({ kind: 'main' });
    expect(readRoute({ search: '?mode=info&panelId=recipe', hash: '' })).toEqual({ kind: 'info', panelId: 'recipe' });
    expect(readRoute({ search: '?mode=info', hash: '' })).toEqual({ kind: 'main' });
    expect(readRoute({ search: '', hash: '#mode=browser&url=https%3A%2F%2Fexample.com' })).toEqual({ kind: 'browser', url: 'https://example.com' });
  });

  it('browser addresses: https only, bare names get https', () => {
    expect(cleanAddress('example.com')).toBe('https://example.com/');
    expect(cleanAddress('http://example.com/a')).toBe('https://example.com/a');
    expect(cleanAddress('javascript:alert(1)')).toBeNull();
    expect(cleanAddress('file:///c:/x')).toBeNull();
    expect(cleanAddress('two words')).toBeNull();
  });
});

describe('markdown', () => {
  it('parses headings, lists, tables and code', () => {
    const blocks = parseBlocks('# Title\n\nSome **bold** text\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\ncode\n```');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'para', 'list', 'table', 'code']);
  });

  it('underscores inside a word are not emphasis; at word edges they are', () => {
    const html = (text: string) => render(<p>{inline(text, () => {})}</p>).container.innerHTML;
    expect(html('open my_file_name.txt and __init__.py now')).toBe('<p>open my_file_name.txt and <strong>init</strong>.py now</p>');
    expect(html('snake_case_word, a__b__c')).toBe('<p>snake_case_word, a__b__c</p>');
    expect(html('an _important_ and __strong__ point (_yes_).')).toBe('<p>an <em>important</em> and <strong>strong</strong> point (<em>yes</em>).</p>');
    expect(html('*a*b and **c**d')).toBe('<p><em>a</em>b and <strong>c</strong>d</p>');
  });

  it('videoEmbed: YouTube and Vimeo links become privacy-friendly players; nothing else does', () => {
    const yt = 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ';
    expect(videoEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.src).toBe(yt);
    expect(videoEmbed('https://youtu.be/dQw4w9WgXcQ?t=10')?.src).toBe(yt);
    expect(videoEmbed('https://youtube.com/shorts/dQw4w9WgXcQ')?.src).toBe(yt);
    expect(videoEmbed('  [The launch](https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=x)  ')).toEqual({ src: yt, title: 'The launch' });
    expect(videoEmbed('https://vimeo.com/76979871')?.src).toBe('https://player.vimeo.com/video/76979871');
    expect(videoEmbed('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(videoEmbed('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(videoEmbed('https://www.youtube.com/watch?v=short')).toBeNull();
    expect(videoEmbed('javascript:alert(1)')).toBeNull();
    expect(videoEmbed('Watch https://youtu.be/dQw4w9WgXcQ now')).toBeNull();
  });

  it('pictures and video lines are blocks only in rich mode (the info panel); chat is unchanged', () => {
    const src = 'Intro\n![Pad](https://example.com/a.png)\nhttps://youtu.be/dQw4w9WgXcQ\nOutro';
    expect(parseBlocks(src, false, true).map((b) => b.type)).toEqual(['para', 'image', 'video', 'para']);
    expect(parseBlocks(src).map((b) => b.type)).toEqual(['para']);
  });

  it('a picture shows only from a fetched data: URI; never straight from the web', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const src = ['![Ready](https://a.example/1.png)', '![Failed](https://a.example/2.png)', '![Waiting](https://a.example/3.png)', '![Sneaky](https://a.example/4.png)'].join('\n');
    const media = { 'https://a.example/1.png': png, 'https://a.example/2.png': '', 'https://a.example/4.png': 'javascript:alert(1)' };
    const { container } = render(<Markdown source={src} onLink={() => {}} media={media} />);
    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute('src')).toBe(png);
    expect(imgs[0].getAttribute('alt')).toBe('Ready');
    const states = [...container.querySelectorAll('figure')].map((f) => f.getAttribute('data-state'));
    expect(states).toEqual(['ready', 'failed', 'loading', 'failed']);
    expect(container.innerHTML).not.toContain('https://a.example/1.png"');
    expect(screen.getByText('Waiting', { selector: '.nx-md-figure-wait' })).toBeTruthy();

    const chat = render(<Markdown source="![Ready](https://a.example/1.png)" onLink={() => {}} />).container;
    expect(chat.querySelector('img')).toBeNull();
  });

  it('a video plays in a sandboxed player with no referrer', () => {
    const { container } = render(<Markdown source="[Launch](https://www.youtube.com/watch?v=dQw4w9WgXcQ)" onLink={() => {}} media={{}} />);
    const frame = container.querySelector('iframe');
    expect(frame?.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(frame?.getAttribute('sandbox')).toContain('allow-scripts');
    expect(frame?.getAttribute('sandbox')).not.toContain('allow-top-navigation');
    expect(frame?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame?.getAttribute('title')).toBe('Launch');
  });
});

describe('info panel window', () => {
  it('shows the title and Markdown; links go out through the app; updates in place', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({
      'get-info-panel-data': { panelId: 'recipe', title: 'Dal', content: '## Steps\n\n1. Wash\n2. Boil\n\n[More](https://example.com) <script>bad()</script>' },
      'open-external-link': { success: true },
    });
    render(<InfoPanelWindow ipc={createIpcClient(ipc.bridge)} panelId="recipe" />);
    expect(await screen.findByRole('heading', { name: 'Dal' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Steps' })).toBeTruthy();
    expect(document.querySelector('script')).toBeNull();
    await user.click(screen.getByRole('link', { name: 'More' }));
    expect(ipc.invoke).toHaveBeenCalledWith('open-external-link', 'https://example.com');
    act(() => ipc.emit('info-panel-updated', { panelId: 'other', title: 'Nope', content: 'x' }));
    act(() => ipc.emit('info-panel-updated', { panelId: 'recipe', title: 'Dal v2', content: 'New' }));
    expect(screen.getByRole('heading', { name: 'Dal v2' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(ipc.invoke).toHaveBeenCalledWith('close-info-panel', { panelId: 'recipe' });
  });

  it('shows the pictures main fetched, and only usable ones', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const ipc = fakeBridge({
      'get-info-panel-data': { panelId: 'news', title: 'News', content: '![Rocket](https://a.example/r.png)\n![Moon](https://a.example/m.png)', media: { 'https://a.example/r.png': png, 'https://a.example/m.png': 42 } },
    });
    const { container } = render(<InfoPanelWindow ipc={createIpcClient(ipc.bridge)} panelId="news" />);
    await screen.findByRole('heading', { name: 'News' });
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(png);
    act(() => ipc.emit('info-panel-updated', { panelId: 'news', title: 'News', content: '![Rocket](https://a.example/r.png)', media: 'nonsense' }));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('figure')?.getAttribute('data-state')).toBe('loading');
  });

  it('says so when the panel has no data', async () => {
    render(<InfoPanelWindow ipc={createIpcClient(fakeBridge({ 'get-info-panel-data': null }).bridge)} panelId="x" />);
    expect(await screen.findByText(/nothing to show/)).toBeTruthy();
  });
});

describe('browser window', () => {
  it('opens the asked page in the user\'s browser', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({ 'open-external-link': { success: true } });
    render(<BrowserWindowPage ipc={createIpcClient(ipc.bridge)} url="https://example.com/news" />);
    expect(screen.getByText('https://example.com/news')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Open in my browser' }));
    expect(ipc.invoke).toHaveBeenCalledWith('open-external-link', 'https://example.com/news');
    expect(await screen.findByText('Opened in your browser.')).toBeTruthy();
  });
});

describe('clipboard quick actions', () => {
  afterEach(() => vi.useRealTimers());

  it('offers actions, runs one, copies the answer', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({ 'clipboard-actions:run': { ok: true, text: 'Short version', direction: 'en-bn' }, 'clipboard-actions:copy': { success: true } });
    render(<ClipboardOffer ipc={createIpcClient(ipc.bridge)} />);
    act(() => ipc.emit('clipboard-actions:offer', { text: 'A long paragraph' }));
    await user.click(screen.getByRole('button', { name: 'Summarise' }));
    expect(ipc.invoke).toHaveBeenCalledWith('clipboard-actions:run', { action: 'summarise', text: 'A long paragraph' });
    expect(await screen.findByText('Short version')).toBeTruthy();
    act(() => ipc.emit('clipboard-actions:offer', { text: 'Something else' }));
    expect(screen.getByText('Short version')).toBeTruthy(); // an answer on screen is not replaced
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(ipc.invoke).toHaveBeenCalledWith('clipboard-actions:copy', { text: 'Short version' });
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('an untouched offer goes away by itself', () => {
    vi.useFakeTimers();
    const ipc = fakeBridge({});
    render(<ClipboardOffer ipc={createIpcClient(ipc.bridge)} />);
    act(() => ipc.emit('clipboard-actions:offer', { text: 'hello' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(AUTO_HIDE_MS + 10);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('pointing at the offer holds it; leaving starts the clock again, and a later copy is offered', () => {
    vi.useFakeTimers();
    const ipc = fakeBridge({});
    render(<ClipboardOffer ipc={createIpcClient(ipc.bridge)} />);
    act(() => ipc.emit('clipboard-actions:offer', { text: 'hello' }));
    fireEvent.mouseEnter(screen.getByRole('dialog'));
    act(() => {
      vi.advanceTimersByTime(AUTO_HIDE_MS * 2);
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.mouseLeave(screen.getByRole('dialog'));
    act(() => ipc.emit('clipboard-actions:offer', { text: 'second copy' }));
    expect(screen.getByText('second copy')).toBeTruthy();
    fireEvent.focus(screen.getAllByRole('button')[0]);
    fireEvent.blur(screen.getAllByRole('button')[0]);
    act(() => {
      vi.advanceTimersByTime(AUTO_HIDE_MS + 10);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('status page', () => {
  it('helpers: times, providers, security entries', () => {
    expect(toMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(ago(Date.now() - 5 * 60_000)).toBe('5 min ago');
    const rows = providerRows({ providers: { groq: { state: 'open', calls: 3, fail: 1, last_error: 'rate_limit', retry_in: 20 }, gemini: { state: 'closed', avg_latency_ms: 1500, calls: 1 } } });
    expect(rows.map((r) => [r.name, r.label, r.latency, r.retryIn])).toEqual([
      ['gemini', 'OK', '1.5 s', 0],
      ['groq', 'Resting', '—', 20],
    ]);
    expect(kindBadge('ipc_refused').label).toBe('Blocked request');
    expect(securityDetails({ kind: 'nav_blocked', ts: 1, url: 'https://x.com', allowed: false })).toBe('address: https://x.com · allowed: no');
  });

  it('shows real data on each tab and honest "not available"', async () => {
    const user = userEvent.setup();
    const ipc = fakeBridge({
      'voice-beta:usage': { ok: false, code: 'engine_off' },
      'sidecars:status': { ok: true, sidecars: [{ name: 'voice-engine', state: 'running', restarts: 2 }] },
      'notify:get-settings': { quietHours: { enabled: true, start: '22:00', end: '07:00' }, phoneAlerts: false, hardwareAlerts: true },
      'notify:recent': { ok: true, items: [] },
      'phone:devices': { ok: false, code: 'signed_out' },
      'security:recent': { ok: true, entries: [{ kind: 'key_saved', ts: Date.now(), provider: 'gemini' }] },
    });
    render(<StatusPage ipc={createIpcClient(ipc.bridge)} onClose={vi.fn()} />);
    expect(await screen.findByText('Voice engine')).toBeTruthy();
    expect(screen.getByText('2 restarts')).toBeTruthy();
    expect(screen.getByText('Not available — the voice engine is not running.')).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'Alerts and phones' }));
    expect(await screen.findByText(/From 22:00 to 07:00/)).toBeTruthy();
    expect(screen.getByText('Sign in to see your phones.')).toBeTruthy();
    expect(screen.getByText('No notifications yet.')).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'Security' }));
    expect(await screen.findByText('Key saved')).toBeTruthy();
    expect(screen.getByText('provider: gemini')).toBeTruthy();
  });
});
