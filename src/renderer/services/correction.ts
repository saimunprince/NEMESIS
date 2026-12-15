/**
 * A correction said or typed right after a turn: "no, I meant open memory", "not that, volume
 * down", "না, মেমোরি খোলো" (plan D14: error correction by voice). The lead-in is taken off, so
 * what is left is matched like any other line by the screen and quick-command matchers; the new
 * command simply runs, and the earlier one is not repeated.
 *
 * Only a clear lead-in counts: "no" needs a comma (or a second "no") after it, so "no music" stays
 * a sentence for the brain. A lead-in with nothing after it ("not that") is left for the brain too,
 * as is "undo that": taking an action back goes through the brain's tools and approvals.
 */
const LEAD_INS: readonly RegExp[] = [
  // "no, I meant X", "no I said X", "na, mane X", "না, আমি বলেছি X"
  /^(?:no|nope|nah|na|না)[\s,.!।]+(?:i meant|i mean|i said|ami bolchi|ami bolechi|mane|আমি বলছি|আমি বলেছি|মানে)[\s,:]+/iu,
  // "not that, X", "no not that X", "eta na, X", "ওটা না, X"
  /^(?:no[\s,]+)?(?:not that(?: one)?|eta na|oita na|ota na|এটা না|ওটা না)[\s,.!।:]+/iu,
  // "I meant X", "sorry, I meant X"
  /^(?:sorry[\s,]+)?(?:i meant|i said|আমি বলেছি)[\s,:]+/iu,
  // "no, X", "no no X", "না না X"
  /^(?:no|nope|na|না)(?:\s*[,.!।]+\s*|\s+(?:no|na|না)[\s,.!।]+)/iu,
];

/** The line without a correction lead-in ("no, no, I meant X" loses all of it), or the line as it was. */
export function withoutCorrection(text: string): string {
  const said = String(text ?? '').trim();
  let line = said;
  for (let pass = 0; pass < 3; pass += 1) {
    const match = LEAD_INS.map((lead) => lead.exec(line)).find(Boolean);
    const rest = match ? line.slice(match[0].length).trim() : '';
    if (!rest) break;
    line = rest;
  }
  // Only "no"s ("no, no"): nothing was meant instead, so the line stays as it was.
  return /^(?:no|nope|nah|na|না)[\s,.!।]*$/iu.test(line) ? said : line;
}
