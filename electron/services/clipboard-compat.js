'use strict';
/**
 * Clipboard for the main process on Electron 45+, where `clipboard` became async and
 * W3C-shaped (readText / writeText / read / write with ClipboardItem). readHTML, readImage,
 * writeHTML and writeImage no longer exist. These helpers give the app the old abilities.
 *
 * `electron` is passed in so the pure parts can be tested with a fake.
 */

function createClipboard(electron) {
  const { clipboard, nativeImage } = electron;
  const ClipboardItem = electron.ClipboardItem || globalThis.ClipboardItem;

  async function items() {
    try { return await clipboard.read(); } catch { return []; }
  }

  return {
    async readText() {
      try { return String((await clipboard.readText()) || ''); } catch { return ''; }
    },
    async readHTML() {
      for (const item of await items()) {
        if (item.types?.includes('text/html')) {
          try { return await (await item.getType('text/html')).text(); } catch { return ''; }
        }
      }
      return '';
    },
    /** The clipboard picture as a nativeImage (empty image when there is none). */
    async readImage() {
      for (const item of await items()) {
        const type = (item.types || []).find((t) => String(t).startsWith('image/'));
        if (!type) continue;
        try {
          const blob = await item.getType(type);
          return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
        } catch { break; }
      }
      return nativeImage.createEmpty();
    },
    async writeText(text) {
      await clipboard.writeText(String(text ?? ''));
    },
    /** Writes text, html and/or a PNG picture (Buffer) as one clipboard entry. */
    async writeRich({ text, html, png } = {}) {
      const parts = {};
      if (text) parts['text/plain'] = new Blob([String(text)], { type: 'text/plain' });
      if (html) parts['text/html'] = new Blob([String(html)], { type: 'text/html' });
      if (png && png.length) parts['image/png'] = new Blob([png], { type: 'image/png' });
      if (!Object.keys(parts).length) return;
      await clipboard.write([new ClipboardItem(parts)]);
    },
  };
}

// How password managers mark what they copy, on Windows and Linux.
const SECRET = ['ExcludeClipboardContentFromMonitorProcessing', 'Clipboard Viewer Ignore', 'x-kde-passwordManagerHint'];
/** Electron 45 names a program's own formats `electron application/osclipboard;format="…"`, and has() says no to the bare name. */
const isSecret = async (clipboard) => (await clipboard.read()).some((i) => i.types.some((t) => SECRET.some((s) => t.includes(s))));

/** For a watcher that asks without waiting: the text found the time before, '' for a password manager's. */
function lastText(clipboard) {
  let seen = ''; let text = '';
  return () => {
    clipboard.readText().then(async (t) => {
      const now = String(t || '');
      if (now === seen) return;
      const secret = now !== '' && await isSecret(clipboard);
      seen = now; text = secret ? '' : now;
    }).catch(() => {});
    return text;
  };
}

module.exports = { createClipboard, isSecret, lastText };
