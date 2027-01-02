// Turns a reply into page elements: headings, lists, tables, code and links. It builds nodes and never parses HTML, so nothing in a
// reply can run or load anything. Pictures are not fetched; they show as links.
/** Cuts a text into blocks. While a reply streams in only the last one changes, so only that one is drawn again. */
export function split(src: string): string[] {
  const out: string[] = []; let cur: string[] = [], fence = ''; const flush = () => { if (cur.length) out.push(cur.join('\n')); cur = []; };
  for (const l of src.replace(/\r/g, '').split('\n')) {
    const f = l.match(/^\s*(```+|~~~+)/)?.[1]; if (fence) { cur.push(l); if (f && f[0] === fence[0] && f.length >= fence.length) { fence = ''; flush(); } continue; }
    if (f) { flush(); fence = f; cur.push(l); continue; } if (!l.trim()) { flush(); continue; } if (/^#{1,4} /.test(l)) { flush(); out.push(l); continue; } cur.push(l);
  }
  flush(); return out;
}
const el = (t: string, cls = '') => { const e = document.createElement(t); if (cls) e.className = cls; return e; };
export type Link = (url: string, text: string) => void;
/** What a link shows when pointed at: its real host (an international name as xn--…), then its address. */
export const linkTitle = (url: string) => { try { const u = new URL(url); return `${u.hostname}\n${u.href.slice(0, 300)}`; } catch { return url.slice(0, 300); } };
/**
 * A link the reply wrote. Its address is not in the page: no `href`, and not an anchor. Chromium warms up the connection of an anchor
 * that is pressed or pointed at (a DNS look-up, then a socket) before a click handler runs, and a host name can carry data. It is still
 * a link to a keyboard and a screen reader: role, a tab stop, Enter and Space, and the real host as its title.
 */
function written(url: string, text: string, link: Link): HTMLElement {
  const a = el('span', 'cx-link'); a.setAttribute('role', 'link'); a.tabIndex = 0; a.title = linkTitle(url); a.textContent = text;
  a.addEventListener('click', () => link(url, text));
  a.addEventListener('keydown', ev => { if ((ev.key !== 'Enter' && ev.key !== ' ') || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey || ev.repeat) return; ev.preventDefault(); link(url, text); });
  return a;
}
function inline(to: HTMLElement, s: string, link: Link, depth = 0) {
  const re = /`([^`\n]+)`|\*\*([^*\n]+(?:\*[^*\n]+)*)\*\*|(?<![\w*])\*([^*\s][^*\n]*)\*(?!\w)|!?\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])/g; let at = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > at) to.append(s.slice(at, m.index)); at = m.index + m[0].length;
    if (m[1] != null) { const c = el('code'); c.textContent = m[1]; to.append(c); } else if (m[2] != null || m[3] != null) { const b = el(m[2] != null ? 'b' : 'em'); if (depth < 3) inline(b, m[2] ?? m[3], link, depth + 1); else b.textContent = m[2] ?? m[3]; to.append(b); }
    else { const url = m[5] ?? m[6]; to.append(written(url, m[4] || url, link)); }
  }
  if (at < s.length) to.append(s.slice(at));
}
export function block(src: string, link: Link, copyWord: () => string, copied: () => string): HTMLElement {
  const lines = src.split('\n'), f = lines[0].match(/^\s*(?:```+|~~~+)\s*([\w+#.-]*)/);
  if (f) {
    const shut = lines.length > 1 && /^\s*(```+|~~~+)\s*$/.test(lines[lines.length - 1]), text = lines.slice(1, shut ? -1 : undefined).join('\n'); const box = el('div', 'cx-code'), top = el('div', 'cx-code-top'), name = el('span'), b = el('button') as HTMLButtonElement, pre = el('pre');
    name.textContent = f[1] || 'code'; b.textContent = copyWord(); b.addEventListener('click', () => void navigator.clipboard.writeText(text).then(() => { b.textContent = copied(); setTimeout(() => b.textContent = copyWord(), 1400); }, () => {})); pre.textContent = text; top.append(name, b); box.append(top, pre); return box;
  }
  const h = src.match(/^(#{1,4}) (.*)$/); if (h) { const e = el('h' + (h[1].length + 2)); inline(e, h[2], link); return e; }
  if (/^\s*(-{3,}|\*{3,})\s*$/.test(src)) return el('hr');
  if (lines.length > 1 && lines[0].includes('|') && /^[\s|:-]+$/.test(lines[1]) && lines[1].includes('-')) {
    const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()), t = el('table'); lines.forEach((l, i) => { if (i === 1) return; const r = el('tr'); for (const c of cells(l)) { const d = el(i ? 'td' : 'th'); inline(d, c, link); r.append(d); } t.append(r); }); const w = el('div', 'cx-table'); w.append(t); return w;
  }
  const item = /^(\s*)(?:([-*+•])|(\d{1,4})[.)])\s+(.*)$/;
  if (item.test(lines[0])) {
    const root = el(lines[0].match(item)![3] ? 'ol' : 'ul') as HTMLOListElement; const n0 = Number(lines[0].match(item)![3] ?? 1); if (n0 > 1) root.start = n0; let last: HTMLElement | null = null, sub: HTMLElement | null = null;
    for (const l of lines) { const m = l.match(item); if (!m) { if (last) { last.append(el('br')); inline(last, l.trim(), link); } continue; } const li = el('li'); inline(li, m[4], link); if (m[1].length >= 2 && last) { if (!sub) { sub = el(m[3] ? 'ol' : 'ul'); (root.lastElementChild ?? root).append(sub); } sub.append(li); } else { sub = null; root.append(li); } last = li; }
    return root;
  }
  if (/^\s*>/.test(lines[0])) { const q = el('blockquote'); lines.forEach((l, i) => { if (i) q.append(el('br')); inline(q, l.replace(/^\s*>\s?/, ''), link); }); return q; }
  const p = el('p'); lines.forEach((l, i) => { if (i) p.append(el('br')); inline(p, l, link); }); return p;
}
