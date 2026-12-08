import { displayText } from '../../state/displayText';

/**
 * A reply as the chat shows it. `displayText` drops the voice directions the brain writes in square
 * brackets ("[smiling]"); a Markdown link also starts with square brackets, so links are set aside
 * first and put back after.
 */
const LINK = /\[([^\]\n]+)\]\((https:\/\/[^)\s]+)\)/g;
// A private-use character no reply holds; it has no brackets, so displayText leaves it alone.
const MARK = '';

/** The reply without voice directions, Markdown kept (this is also what Copy puts on the clipboard). */
export function replyText(raw: string): string {
  const links: string[] = [];
  const guarded = String(raw ?? '')
    .split(MARK)
    .join('')
    .replace(LINK, (whole) => {
      links.push(whole);
      return `${MARK}${links.length - 1}${MARK}`;
    });
  return displayText(guarded).replace(new RegExp(`${MARK}(\\d+)${MARK}`, 'g'), (_, n: string) => links[Number(n)] ?? '');
}

const BARE = /(^|[\s(])(https:\/\/[^\s<>()[\]`]+)/g;

/**
 * The same text for the Markdown reader, with plain https addresses turned into links.
 * Code is left exactly as written: nothing changes inside ``` blocks or `inline code`.
 */
export function replyMarkdown(raw: string): string {
  let fenced = false;
  return replyText(raw)
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      return line
        .split(/(`[^`]*`|\[[^\]\n]+\]\([^)\s]+\))/)
        .map((part, i) =>
          i % 2
            ? part
            : part.replace(BARE, (_, before: string, url: string) => {
                // Punctuation that ends the sentence is not part of the address.
                const tail = /[.,;:!?'"।]+$/.exec(url)?.[0] ?? '';
                const clean = tail ? url.slice(0, -tail.length) : url;
                return `${before}[${clean}](${clean})${tail}`;
              }),
        )
        .join('');
    })
    .join('\n');
}
