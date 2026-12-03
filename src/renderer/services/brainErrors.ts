/**
 * What a failed Visual Hub page or world brief means, in plain words. The codes come from
 * voice-beta-manager (route and start) and the engine (visual.py / world.py `classify`).
 */
const MESSAGES: Record<string, string> = {
  brain_not_claude: 'The brain chosen in Settings cannot do this. Pick Claude, Gemini or OpenRouter (or Jarvis Cloud) under Settings → Brain.',
  cloud_no_agent: 'Your Jarvis Cloud plan does not include this.',
  no_access: 'This Jarvis is not unlocked on this PC.',
  auth: 'The brain refused the key. Check it in Settings → Keys.',
  no_credit: 'The brain account has no credit left.',
  rate_limit: 'The brain is busy or over its limit right now. Try again in a minute.',
  blocked: 'Your plan limit for today is used up.',
  upstream: 'The brain service had a problem. Try again in a moment.',
  engine_stopped: 'The voice engine stopped before it finished.',
  engine_failed: 'The voice engine could not start.',
  engine_unreachable: 'The voice engine is not answering.',
  timeout: 'It took too long and was stopped.',
  bad_request: 'The request was refused as malformed.',
  not_allowed: 'This interface is not allowed to ask for that.',
  no_bridge: 'This page needs the Jarvis app.',
  busy: 'Another one is still running.',
  empty: 'The brain sent back nothing usable.',
};

export function brainErrorText(code: string | undefined, message?: string): string {
  const key = String(code || '');
  if (MESSAGES[key]) return MESSAGES[key];
  const missing = /^(\w+)_key_missing$/.exec(key);
  if (missing) return `No ${missing[1] === 'anthropic' ? 'Claude' : missing[1][0].toUpperCase() + missing[1].slice(1)} key is set. Add it in Settings → Keys.`;
  const detail = String(message || '').trim();
  return detail ? `It did not work: ${detail.slice(0, 200)}` : `It did not work${key ? ` (${key})` : ''}.`;
}
