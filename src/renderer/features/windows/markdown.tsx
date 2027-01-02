import type { ReactNode } from 'react';

/**
 * A small Markdown reader for the info panel: headings, paragraphs, lists, quotes, code blocks,
 * tables, **bold**, *italic*, `code` and [links](https://…). It builds React elements only — no
 * HTML from the text is ever inserted — and links are handed to `onLink` (never followed in-page;
 * the page's markup does not even hold their address, see WrittenLink), with their visible text:
 * a model wrote both, so main reads them together before anything opens (R4-URL-12,
 * electron/services/outside-url.js linkNotice). Every link shows where it really goes
 * when pointed at (`linkTitle`): the host as the system will read it, then the address.
 *
 * In the info panel only (`media` given), two more kinds of line (idea from adewaskar/jarvis, MIT,
 * (c) 2026 Aditya Dewaskar, bridge/panels.mjs: the assistant's panels carry pictures and video):
 *   ![caption](https://…)        a picture, shown from the bytes the app fetched (`media`), never
 *                                loaded by the page; until then, or if it failed, its caption
 *   a YouTube or Vimeo address   that video, playable in the panel (youtube-nocookie / Vimeo
 *   (alone on its line)          player), in a sandboxed frame that sends no referrer
 * The chat uses the same reader without `media`: such lines stay ordinary text there.
 */
export type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'para'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'quote'; text: string }
  | { type: 'code'; text: string }
  | { type: 'table'; head: string[]; rows: string[][] }
  | { type: 'rule' }
  | { type: 'image'; alt: string; url: string }
  | { type: 'video'; src: string; title: string };

const IMAGE_LINE = /^\s*!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)\s*$/;

/** The embed address of a YouTube / Vimeo link (a bare URL, or [title](url)), or null. */
export function videoEmbed(line: string): { src: string; title: string } | null {
  const linked = /^\s*\[([^\]]+)\]\((https:\/\/[^)\s]+)\)\s*$/.exec(line);
  const raw = linked ? linked[2] : line.trim();
  const title = linked ? linked[1] : '';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || /\s/.test(raw)) return null;
  const host = url.hostname.replace(/^(www\.|m\.)/, '');
  let id = '';
  if (host === 'youtu.be') id = url.pathname.slice(1);
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.pathname === '/watch' ? url.searchParams.get('v') ?? '' : (/^\/(?:embed|shorts|live)\/([^/]+)/.exec(url.pathname)?.[1] ?? '');
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(id)) return { src: `https://www.youtube-nocookie.com/embed/${id}`, title: title || 'YouTube video' };
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const vid = /^\/(?:video\/)?(\d{1,12})\/?$/.exec(url.pathname)?.[1];
    if (vid) return { src: `https://player.vimeo.com/video/${vid}`, title: title || 'Vimeo video' };
  }
  return null;
}

/** Only pictures the app fetched and checked: a base64 PNG / JPEG / GIF / WebP. */
const SAFE_PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

/** `breaks`: a paragraph keeps its line breaks (chat replies); otherwise its lines join into one.
 * `rich`: picture and video lines become their own blocks (the info panel). */
export function parseBlocks(source: string, breaks = false, rich = false): Block[] {
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (rich) {
      const img = IMAGE_LINE.exec(line);
      const video = img ? null : videoEmbed(line);
      if (img || video) {
        out.push(img ? { type: 'image', alt: img[1].trim(), url: img[2] } : { type: 'video', ...video! });
        i++;
        continue;
      }
    }
    if (/^\s*```/.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push({ type: 'code', text: body.join('\n') });
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      out.push({ type: 'heading', level: h[1].length, text: h[2] });
      i++;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ type: 'rule' });
      i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const head = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]));
      out.push({ type: 'table', head, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push({ type: 'quote', text: body.join(' ') });
      continue;
    }
    const bullet = /^\s*([-*+]|\d+[.)])\s+/;
    if (bullet.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && (bullet.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (bullet.test(lines[i])) items.push(lines[i].replace(bullet, ''));
        else items[items.length - 1] += ` ${lines[i].trim()}`;
        i++;
      }
      out.push({ type: 'list', ordered, items });
      continue;
    }
    const body: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[i]) && !(rich && body.length && (IMAGE_LINE.test(lines[i]) || videoEmbed(lines[i])))) body.push(lines[i++].trim());
    if (!body.length) body.push(lines[i++].trim());
    out.push({ type: 'para', text: body.join(breaks ? '\n' : ' ') });
  }
  return out;
}

// `_` and `__` only mark emphasis at word edges, so my_file_name.txt keeps its underscores.
const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*|(?<![\p{L}\p{M}\p{N}_])__[^_]+__(?![\p{L}\p{M}\p{N}_]))|(\*[^*\s][^*]*\*|(?<![\p{L}\p{M}\p{N}_])_[^_\s][^_]*_(?![\p{L}\p{M}\p{N}_]))|(\[[^\]]+\]\([^)\s]+\))/u;

/** What a link shows when pointed at: its real host (an international name as xn--…), then its address. */
export function linkTitle(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}\n${u.href.slice(0, 300)}`;
  } catch {
    return url.slice(0, 300);
  }
}

export type OnLink = (url: string, text: string) => void;

/**
 * A link a model wrote. Its address is NOT in the page's markup: there is no `href`, and the
 * element is not an anchor. Chromium warms up the connection of an anchor that is pressed or
 * pointed at (a DNS look-up, then a socket) before any click handler has run, and a host name can
 * carry data; in the live check of round 4 that look-up left about 175 ms before main's warning
 * dialog was up. With no address to read, nothing leaves until main has read the link (and asked,
 * when it must) and handed it to the system. It is still a link to a keyboard and a screen reader:
 * role, a tab stop, Enter and Space, and the real host as its title.
 */
function WrittenLink({ url, text, onLink }: { url: string; text: string; onLink: OnLink }) {
  return (
    <span
      className="nx-md-link"
      role="link"
      tabIndex={0}
      title={linkTitle(url)}
      onClick={() => onLink(url, text)}
      onKeyDown={(e) => {
        if ((e.key !== 'Enter' && e.key !== ' ') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return;
        e.preventDefault();
        onLink(url, text);
      }}
    >
      {text}
    </span>
  );
}

export function inline(text: string, onLink: OnLink, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) {
      out.push(rest);
      break;
    }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const token = m[0];
    const k = `${key}-${n++}`;
    if (m[1]) out.push(<code key={k}>{token.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={k}>{inline(token.slice(2, -2), onLink, k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{inline(token.slice(1, -1), onLink, k)}</em>);
    else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)!;
      const url = link[2];
      if (/^https:\/\//i.test(url)) out.push(<WrittenLink key={k} url={url} text={link[1]} onLink={onLink} />);
      else out.push(link[1]);
    }
    rest = rest.slice(m.index + token.length);
  }
  return out;
}

/** `codeAction` draws something beside each code block (the chat puts a Copy button there). */
export function Markdown({ source, onLink, breaks = false, codeAction, media }: { source: string; onLink: OnLink; breaks?: boolean; codeAction?: (code: string) => ReactNode; media?: Record<string, string> }) {
  const blocks = parseBlocks(source, breaks, media !== undefined);
  return (
    <div className="nx-md">
      {blocks.map((b, i) => {
        const k = `b${i}`;
        switch (b.type) {
          case 'heading': {
            const Tag = (`h${Math.min(6, b.level + 1)}` as unknown) as 'h2';
            return <Tag key={k}>{inline(b.text, onLink, k)}</Tag>;
          }
          case 'para':
            return <p key={k}>{inline(b.text, onLink, k)}</p>;
          case 'quote':
            return <blockquote key={k}>{inline(b.text, onLink, k)}</blockquote>;
          case 'code':
            if (codeAction)
              return (
                <div key={k} className="nx-md-code">
                  {codeAction(b.text)}
                  <pre>
                    <code>{b.text}</code>
                  </pre>
                </div>
              );
            return (
              <pre key={k}>
                <code>{b.text}</code>
              </pre>
            );
          case 'rule':
            return <hr key={k} />;
          case 'image': {
            const got = media?.[b.url];
            const ready = typeof got === 'string' && SAFE_PICTURE.test(got);
            return (
              <figure key={k} className="nx-md-figure" data-state={ready ? 'ready' : typeof got === 'string' ? 'failed' : 'loading'}>
                {ready ? <img src={got} alt={b.alt} /> : <span className="nx-md-figure-wait">{b.alt || b.url}</span>}
                {b.alt && ready ? <figcaption>{b.alt}</figcaption> : null}
              </figure>
            );
          }
          case 'video':
            return (
              <figure key={k} className="nx-md-video">
                <iframe
                  src={b.src}
                  title={b.title}
                  sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
                  referrerPolicy="no-referrer"
                  allow="encrypted-media; picture-in-picture; fullscreen"
                  allowFullScreen
                  loading="lazy"
                />
              </figure>
            );
          case 'list': {
            const items = b.items.map((it, j) => <li key={j}>{inline(it, onLink, `${k}-${j}`)}</li>);
            return b.ordered ? <ol key={k}>{items}</ol> : <ul key={k}>{items}</ul>;
          }
          case 'table':
            return (
              <div key={k} className="nx-md-table">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        <th key={j}>{inline(c, onLink, `${k}-h${j}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((c, j) => (
                          <td key={j}>{inline(c, onLink, `${k}-${r}-${j}`)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}
