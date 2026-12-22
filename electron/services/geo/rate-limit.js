'use strict';
/**
 * Token buckets for the geo provider calls (Phase E): the provider's limits and the user's quota
 * are spent only as fast as a person can use a map. A refused call is answered at once with
 * code `rate_limited`; it is never queued without end.
 */

/**
 * @param {object} o
 * @param {number} o.perSecond   refill rate
 * @param {number} o.burst       bucket size
 * @param {() => number} [o.now]
 */
function createRateLimiter({ perSecond, burst, now = () => Date.now() }) {
  let tokens = burst;
  let last = now();
  let refused = 0;

  /** Takes `n` tokens (default 1) all at once, or none. */
  function take(n = 1) {
    const t = now();
    tokens = Math.min(burst, tokens + ((t - last) / 1000) * perSecond);
    last = t;
    if (tokens >= n) { tokens -= n; return true; }
    refused += 1;
    return false;
  }

  return { take, stats: () => ({ tokens: Math.floor(tokens), refused }) };
}

module.exports = { createRateLimiter };
