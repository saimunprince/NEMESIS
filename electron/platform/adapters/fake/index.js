'use strict';
// The fake adapter (docs/PLATFORM_ARCHITECTURE.md section 7): a capability whose native layer is
// a transport the test controls. The contract tests drive it, including a transport that swallows
// the action, to prove that act() never turns an unseen effect into a success.

const { act } = require('../../contract');

/**
 * transport.send(args) does the action and returns a payload (or throws);
 * transport.readBack(payload, args) returns true / false / undefined (seen / not seen / cannot tell).
 */
function fakeCapability({ capability, platform = 'unknown', executionMethod = 'fake', transport }) {
  return (args = {}) => act({
    capability,
    platform,
    executionMethod,
    run: () => transport.send(args),
    verify: typeof transport.readBack === 'function' ? (payload) => transport.readBack(payload, args) : undefined,
  });
}

/** A transport that keeps what it was sent, like a real device would; `swallow` drops it instead. */
function recordingTransport({ swallow = false } = {}) {
  const state = { sent: [] };
  return {
    state,
    send(args) { if (!swallow) state.sent.push(args); return { accepted: true }; },
    readBack(_payload, args) { return state.sent.includes(args); },
  };
}

module.exports = { fakeCapability, recordingTransport };
