import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { createIpcClient } from '../../services/ipc';
import type { Message } from '../../state/chatMachine';
import { fakeBridge } from '../../test/fakes';
import { MessageList } from '../chat/MessageList';
import { InfoPanelWindow } from './InfoPanelWindow';
import { Markdown } from './markdown';
import { block } from '../../../cockpit/page/src/chat/markdown';

// Round 4, live check (evidence 96-netlog-evil-example-dns.txt): a click on
// [good.example](https://evil.example/) made Chromium look up evil.example about 175 ms before main's
// warning dialog was on screen. The page had given the anchor a real `href`, and Chromium warms up
// the connection of an anchor that is pressed (and may do so when it is pointed at). A host name
// can carry data, so the look-up is a leak whatever the dialog's answer.
// A link a model wrote therefore has NO address in the page's markup: nothing for Chromium to
// resolve, connect to or follow. It stays a link for a keyboard and a screen reader.
const SOURCE = 'Go to [good.example](https://evil.example/path?q=1) or https://plain.example/x now.';

/** Every attribute value in the tree that holds a web address, except `title` (text shown on hover). */
function addressesInMarkup(root: ParentNode): string[] {
  const out: string[] = [];
  for (const node of root.querySelectorAll('*')) {
    for (const attr of Array.from(node.attributes)) {
      if (attr.name === 'title') continue;
      if (/https?:|evil\.example|plain\.example/i.test(attr.value)) out.push(`${node.tagName.toLowerCase()}[${attr.name}]`);
    }
  }
  return out;
}

function expectAddresslessLink(link: HTMLElement, host: string) {
  expect(link.hasAttribute('href')).toBe(false);
  expect(link.getAttribute('role')).toBe('link');
  expect(link.getAttribute('tabindex')).toBe('0');
  expect(link.getAttribute('title')?.split('\n')[0]).toBe(host);
}

describe('a link a model wrote carries no address in the page', () => {
  it('the Markdown reader: no href, still a link for the keyboard, opened by click, Enter and Space', async () => {
    const onLink = vi.fn();
    const user = userEvent.setup();
    const { container } = render(<Markdown source={'[good.example](https://evil.example/path?q=1)'} onLink={onLink} />);
    const link = screen.getByRole('link', { name: 'good.example' });
    expectAddresslessLink(link, 'evil.example');
    expect(addressesInMarkup(container)).toEqual([]);
    await user.click(link);
    expect(onLink).toHaveBeenLastCalledWith('https://evil.example/path?q=1', 'good.example');
    link.focus();
    await user.keyboard('{Enter}');
    expect(onLink).toHaveBeenCalledTimes(2);
    await user.keyboard(' ');
    expect(onLink).toHaveBeenCalledTimes(3);
    // Other keys, and keys held with a modifier, are not an activation.
    fireEvent.keyDown(link, { key: 'a' });
    fireEvent.keyDown(link, { key: 'Enter', ctrlKey: true });
    expect(onLink).toHaveBeenCalledTimes(3);
  });

  it('the chat', async () => {
    const bridge = fakeBridge({ 'open-external-link': { success: true } });
    const user = userEvent.setup();
    const messages: Message[] = [
      { id: 'u1', role: 'user', text: 'Where?', via: 'typed', at: 1000 },
      { id: 'a1', role: 'assistant', text: SOURCE, at: 2000 },
    ];
    const { container } = render(
      <SessionDepsContext.Provider value={{ ipc: createIpcClient(bridge.bridge) }}>
        <MessageList messages={messages} />
      </SessionDepsContext.Provider>,
    );
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    expectAddresslessLink(links[0], 'evil.example');
    expectAddresslessLink(links[1], 'plain.example');
    expect(container.querySelectorAll('a[href]')).toHaveLength(0);
    expect(addressesInMarkup(container)).toEqual([]);
    links[0].focus();
    await user.keyboard('{Enter}');
    expect(bridge.invoke).toHaveBeenCalledWith('open-external-link', { url: 'https://evil.example/path?q=1', text: 'good.example' });
  });

  it('the info panel', async () => {
    const bridge = fakeBridge({ 'get-info-panel-data': { panelId: 'p', title: 'Panel', content: SOURCE.replace(' or https://plain.example/x now.', '.') }, 'open-external-link': { success: true } });
    const user = userEvent.setup();
    const { container } = render(<InfoPanelWindow ipc={createIpcClient(bridge.bridge)} panelId="p" />);
    const link = await screen.findByRole('link', { name: 'good.example' });
    expectAddresslessLink(link, 'evil.example');
    expect(container.querySelectorAll('a[href]')).toHaveLength(0);
    expect(addressesInMarkup(container)).toEqual([]);
    await user.click(link);
    expect(bridge.invoke).toHaveBeenCalledWith('open-external-link', { url: 'https://evil.example/path?q=1', text: 'good.example' });
  });

  it('the cockpit chat', () => {
    const opened: [string, string][] = [];
    const box = block(SOURCE, (url, text) => opened.push([url, text]), () => 'Copy', () => 'Copied');
    document.body.append(box);
    try {
      const links = Array.from(box.querySelectorAll<HTMLElement>('[role="link"]'));
      expect(links).toHaveLength(2);
      expectAddresslessLink(links[0], 'evil.example');
      expectAddresslessLink(links[1], 'plain.example');
      expect(box.querySelectorAll('[href]')).toHaveLength(0);
      expect(addressesInMarkup(box)).toEqual([]);
      links[0].click();
      fireEvent.keyDown(links[0], { key: 'Enter' });
      fireEvent.keyDown(links[1], { key: ' ' });
      fireEvent.keyDown(links[1], { key: 'x' });
      expect(opened).toEqual([
        ['https://evil.example/path?q=1', 'good.example'],
        ['https://evil.example/path?q=1', 'good.example'],
        ['https://plain.example/x', 'https://plain.example/x'],
      ]);
    } finally {
      box.remove();
    }
  });
});
