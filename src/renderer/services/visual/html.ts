/**
 * Turning what the visual brain wrote into a page the sandboxed frame can show.
 *
 * The brain is asked for a bare HTML document, but models sometimes wrap it in a Markdown fence or
 * say a line before it. `extractHtml` keeps only the document. `guardHtml` then adds a strict
 * Content-Security-Policy of its own, so the page cannot load or send anything even though the
 * app's own policy is wider (it allows any connect-src for providers).
 */

/** The most page text kept for one visual (a full page is ~20–60 KB). */
export const MAX_PAGE_CHARS = 400_000;

/** Nothing from outside: inline style and script only, pictures as data:/blob: only. */
export const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

const DOC_START = /<!doctype\s+html|<html[\s>]/i;
const FENCE_OPEN = /```[a-z]*[ \t]*\r?\n/i;

/** The HTML document inside the brain's answer ('' while nothing usable has arrived). */
export function extractHtml(raw: string): string {
  let text = String(raw ?? '');
  const start = text.search(DOC_START);
  if (start >= 0) text = text.slice(start);
  else {
    const fence = FENCE_OPEN.exec(text);
    if (fence) text = text.slice(fence.index + fence[0].length);
    else {
      const tag = text.indexOf('<');
      if (tag < 0) return '';
      text = text.slice(tag);
    }
  }
  const end = text.search(/<\/html\s*>/i);
  if (end >= 0) text = text.slice(0, end).concat('</html>');
  else text = text.replace(/\r?\n```[\s\S]*$/, '');
  return text.slice(0, MAX_PAGE_CHARS).trim();
}

/** The page with its own strict policy first in <head> (added before anything the brain wrote). */
export function guardHtml(html: string): string {
  if (!html) return '';
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + meta + html.slice(head.index + head[0].length);
  const root = /<html(\s[^>]*)?>/i.exec(html);
  if (root) return `${html.slice(0, root.index + root[0].length)}<head>${meta}</head>${html.slice(root.index + root[0].length)}`;
  return `<!DOCTYPE html><html><head>${meta}</head><body>${html}</body></html>`;
}

/** The page's own <title>, if it has one. */
export function pageTitle(html: string): string {
  const m = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(html);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}
