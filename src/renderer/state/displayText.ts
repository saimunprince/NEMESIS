/**
 * What the chat shows of a reply. The brain writes performance directions for the voice
 * ("[warm, gentle]", "[smiling]", "[sigh]") and the voice engine drops them before speaking
 * (jarvis-voice tts_gemini.split_directions / offline_voice.speakable_pieces); the screen drops
 * them too. A direction still being streamed ("… [smil") is hidden until it closes.
 */
export function displayText(raw: string): string {
  let text = String(raw ?? '');
  // Closed directions and sound tags.
  text = text.replace(/\[[^\[\]]*\]/g, ' ').replace(/<\/?[a-z][a-z:_ -]{0,30}>/gi, ' ');
  // An opening bracket that has not closed yet (mid-stream): hide the rest.
  const open = text.search(/\[[^\]]*$/);
  if (open >= 0) text = text.slice(0, open);
  // Stray brackets, then tidy the spaces (keep line breaks).
  text = text.replace(/[[\]]/g, ' ');
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').replace(/ ([,.!?।])/g, '$1').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The same reply twice? Compared on what is shown, ignoring case and spacing. */
/** Is `part` (a spoken line) already inside `whole` (a reply shown in full)? */
export function containsReply(whole: string, part: string): boolean {
  const norm = (s: string) => displayText(s).toLowerCase().replace(/\s+/g, ' ').trim();
  const p = norm(part);
  return Boolean(p) && norm(whole).includes(p);
}

export function sameReply(a: string, b: string): boolean {
  const norm = (s: string) => displayText(s).toLowerCase().replace(/\s+/g, ' ').trim();
  const x = norm(a);
  return Boolean(x) && x === norm(b);
}
