/**
 * Stand-in for @daily-co/daily-js, which @pipecat-ai/small-webrtc-transport imports for its default
 * media manager. That manager downloads Daily's call code from their CDN at run time; this interface
 * uses its own (services/micManager.ts) and loads nothing remote, so the real package is replaced by
 * this stub at build time (vite.config.mts `resolve.alias`). Calling it is a bug, so it says so.
 */
const notBundled = () => {
  throw new Error('daily-js is not part of this build: pass a mediaManager to SmallWebRTCTransport.');
};

const Daily = {
  getCallInstance: () => null,
  createCallObject: notBundled,
};

export default Daily;
