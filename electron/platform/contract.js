'use strict';
// The Platform API's result shape (docs/PLATFORM_ARCHITECTURE.md section 4.1): every call answers
// with one object and never throws across the API boundary. Builders, a checker, and act(), which
// runs an action and its effect check so that no adapter can report a success it did not see.

const CONTRACT = require('./platform-contract.json');

const ERROR_CODES = Object.freeze(Object.keys(CONTRACT.errorCodes));
const ENVIRONMENTS = Object.freeze([...CONTRACT.environments]);
const CAPABILITIES = Object.freeze([...CONTRACT.capabilities]);
const CAPABILITY_STATUSES = Object.freeze([...CONTRACT.capabilityStatuses]);

function base(capability, platform, executionMethod) {
  return {
    capability: String(capability || ''),
    platform: ENVIRONMENTS.includes(platform) ? platform : 'unknown',
    executionMethod: String(executionMethod || ''),
  };
}

/** A call that was carried out. `verificationStatus` defaults to 'unverified': never 'verified' on trust. */
function ok({ capability, platform, executionMethod, result = null, verificationStatus = 'unverified' }) {
  if (verificationStatus === 'failed') throw new Error('ok() with a failed verification: use fail(VERIFICATION_FAILED)');
  if (!CONTRACT.verificationStatuses.includes(verificationStatus)) throw new Error(`unknown verificationStatus ${verificationStatus}`);
  return {
    success: true,
    ...base(capability, platform, executionMethod),
    result,
    verificationStatus,
    errorCode: null,
    errorMessage: null,
    recoverable: false,
  };
}

/** A call that was not carried out, or whose effect was not seen. */
function fail({ capability, platform, executionMethod, errorCode, errorMessage = '', recoverable, verificationStatus }) {
  if (!ERROR_CODES.includes(errorCode)) throw new Error(`unknown errorCode ${errorCode}`);
  return {
    success: false,
    ...base(capability, platform, executionMethod),
    result: null,
    verificationStatus: verificationStatus || (errorCode === 'VERIFICATION_FAILED' ? 'failed' : 'not-applicable'),
    errorCode,
    errorMessage: String(errorMessage || errorCode),
    recoverable: typeof recoverable === 'boolean' ? recoverable : CONTRACT.errorCodes[errorCode].recoverable,
  };
}

/** The ways a result breaks the contract; [] when it keeps it. Used by the contract tests. */
function problems(r) {
  const out = [];
  if (!r || typeof r !== 'object') return ['not an object'];
  for (const f of CONTRACT.resultFields) if (!(f in r)) out.push(`missing ${f}`);
  if (typeof r.success !== 'boolean') out.push('success is not a boolean');
  if (!ENVIRONMENTS.includes(r.platform)) out.push(`unknown platform ${r.platform}`);
  if (!CONTRACT.verificationStatuses.includes(r.verificationStatus)) out.push(`unknown verificationStatus ${r.verificationStatus}`);
  if (r.success && r.verificationStatus === 'failed') out.push('success with a failed verification');
  if (r.success && r.errorCode !== null) out.push('success with an errorCode');
  if (!r.success && !ERROR_CODES.includes(r.errorCode)) out.push(`unknown errorCode ${r.errorCode}`);
  if (!r.success && !r.errorMessage) out.push('failure without a message');
  if (!r.success && CONTRACT.needsFix.includes(r.errorCode) && !/\b(install|allow|grant|enable|open|start|run)\b/i.test(r.errorMessage)) {
    out.push(`${r.errorCode} without a fix in errorMessage`);
  }
  if (typeof r.recoverable !== 'boolean') out.push('recoverable is not a boolean');
  return out;
}

/** A typed failure an adapter may throw inside act(); it becomes fail() at the boundary. */
class PlatformError extends Error {
  constructor(code, message, { recoverable } = {}) {
    super(message || code);
    this.code = code;
    this.recoverable = recoverable;
  }
}

/**
 * Run an action and, when given, its effect check. `run()` returns the payload; `verify(payload)`
 * returns true (seen), false (not seen) or undefined (cannot tell). A throw never crosses the API:
 * a PlatformError keeps its code, anything else is reported as the given `onError` code.
 */
async function act({ capability, platform, executionMethod, run, verify, onError = 'DEPENDENCY_MISSING' }) {
  const who = { capability, platform, executionMethod };
  let payload;
  try {
    payload = await run();
  } catch (err) {
    if (err instanceof PlatformError && ERROR_CODES.includes(err.code)) {
      return fail({ ...who, errorCode: err.code, errorMessage: err.message, recoverable: err.recoverable });
    }
    return fail({ ...who, errorCode: onError, errorMessage: err?.message || String(err) });
  }
  if (typeof verify !== 'function') return ok({ ...who, result: payload, verificationStatus: 'unverified' });
  let seen;
  try { seen = await verify(payload); } catch { seen = undefined; }
  if (seen === false) return fail({ ...who, errorCode: 'VERIFICATION_FAILED', errorMessage: `${capability}: the action ran but its effect was not seen.` });
  return ok({ ...who, result: payload, verificationStatus: seen === true ? 'verified' : 'unverified' });
}

module.exports = { CONTRACT, ERROR_CODES, ENVIRONMENTS, CAPABILITIES, CAPABILITY_STATUSES, ok, fail, problems, act, PlatformError };
