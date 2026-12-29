'use strict';
// The album's refusals carry a code as well as their sentence. The sentence is what the voice brain is
// told; the page shows its own words for the code, in English or Bangla (src/renderer/i18n `photos.err.*`).
const { SAY } = require('./service');
const { TEXT } = require('./photos');

const CODE_OF = new Map();
// The service's sentences first: where the album store says the same thing in the same words, one code serves.
for (const [code, sentence] of [...Object.entries(TEXT), ...Object.entries(SAY)]) CODE_OF.set(sentence, code);

/** The code of a refusal sentence, or '' for text that is not one of the album's own. */
function codeOf(sentence) {
  return typeof sentence === 'string' ? CODE_OF.get(sentence) || '' : '';
}

/** A failed answer with its code added; anything else unchanged. */
function withCode(result) {
  if (!result || typeof result !== 'object' || result.ok !== false || result.code) return result;
  const code = codeOf(result.text);
  return code ? { ...result, code } : result;
}

module.exports = { codeOf, withCode, CODES: [...new Set(CODE_OF.values())] };
