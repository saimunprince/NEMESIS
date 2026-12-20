'use strict';
/**
 * Self-awareness (docs/SELF_AWARENESS_PLAN.md): the small readers main.js hands to createSelf,
 * kept here so that each one has a test (tests/node/self-wiring.test.js). Every function is pure:
 * it is given what main.js already holds and reads nothing by itself.
 *
 * The rule they keep: a setting that could not be read is `undefined` or `null` ("not measured"),
 * and only a setting that WAS read may say "none" or "no".
 */

/**
 * The chosen character.
 *   last   the character of the last conversation config sent to the engine ({ id, name, description })
 *   cfg    the saved voice settings, or null when they could not be read
 * Answers the record; `null` only when the settings were read and hold no character; `undefined`
 * when they were not read (identity.js then says "not_measured", never "no character chosen").
 */
function characterOf(last, cfg) {
  if (last && typeof last === 'object') return last;
  if (!cfg || typeof cfg !== 'object') return undefined;
  const id = typeof cfg.characterId === 'string' ? cfg.characterId.trim() : '';
  return id ? { id } : null;
}

/** The brain in use is Jarvis Cloud: there the saved provider and its settings do not apply. */
const isCloud = (cfg) => Boolean(cfg) && cfg.mode === 'cloud';

/**
 * The brain in use.
 *   cfg       the saved voice settings (voice-beta/config.js getConfig), or null
 *   resolved  what the running engine last said about a swapped model: { provider, wanted, using }
 *             (engine event "model_resolved"), or null
 * `basis: 'config'`: the saved setting. `basis: 'engine'`: the running engine reported the model
 * it really uses in place of the saved one. A fallback to another brain during a turn is not
 * reported by the engine, so 'config' means "what is set", not "what answered the last turn".
 */
function brainOf(cfg, resolved = null) {
  if (!cfg || typeof cfg !== 'object') return null;
  if (isCloud(cfg)) return { provider: 'cloud', basis: 'config' };
  const provider = typeof cfg.provider === 'string' ? cfg.provider : undefined;
  const model = provider && cfg.models && typeof cfg.models === 'object' && typeof cfg.models[provider] === 'string' ? cfg.models[provider] : undefined;
  if (resolved && typeof resolved === 'object' && provider && resolved.provider === provider && model && resolved.wanted === model
    && typeof resolved.using === 'string' && resolved.using) {
    return { provider, model: resolved.using, basis: 'engine', configuredModel: model };
  }
  return { provider, model, basis: 'config' };
}

/**
 * The limits of the brain in use (Roamies R9 Lite mode, R10 "can see images").
 * "Can see images" is a setting of the user's own Ollama brain only. In cloud mode the saved
 * provider is not the brain in use, so its setting says nothing: `seesImages` is null there, as
 * it is for every other provider.
 */
function modelLimitsOf(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  const said = !isCloud(cfg) && cfg.provider === 'ollama' && cfg.localVision && typeof cfg.localVision === 'object' ? cfg.localVision.ollama : 'unset';
  return { lite: cfg.lite === true, seesImages: said === 'yes' ? true : said === 'no' ? false : null };
}

/**
 * The memory of the person on `channel` ('typed': at the screen, 'voice': speaking).
 *   scope   identity/memory-scope.js, or null (People not built in)
 *   owner   the app's own memory service
 * While "each person has their own memory" is on, the scope picks the store of that channel's
 * person, or answers `{ ok: false, code }` when nobody's may be used. Otherwise the app's memory.
 */
function memoryFor(scope, owner, channel = 'typed') {
  let personal = false;
  try { personal = Boolean(scope && typeof scope.active === 'function' && scope.active()); } catch { return { ok: false, code: 'unavailable' }; }
  if (!personal) return owner || null;
  return scope.workMemory(channel === 'voice' ? 'voice' : 'typed');
}

/**
 * One list of that person's memory for the goals view: `call(store)` on their store, or the
 * scope's refusal as `{ ok: false, reason }` (goals.js shows it as "not_allowed").
 */
function fromMemory(scope, owner, channel, call) {
  const got = memoryFor(scope, owner, channel);
  if (!got) return { ok: false, reason: 'not_measured' };
  if (got.ok === false) return { ok: false, reason: String(got.code || got.reason || 'unavailable') };
  return call(got.ok === true && got.store ? got.store : got);
}

module.exports = { characterOf, brainOf, modelLimitsOf, memoryFor, fromMemory, isCloud };
