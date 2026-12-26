'use strict';
/**
 * Screenshots for smoke runs of a development build (AXE_SMOKE=1).
 *
 * webContents.capturePage() asks the compositor (viz) for a copy of the next frame. When no frame is
 * drawn for that request, Chromium answers with an empty result and Electron rejects with
 * "UnknownVizError". That happens when the window is covered by another window (Windows native
 * occlusion marks it hidden and the display stops drawing), when it is minimised, or when the GPU
 * process is too busy to draw before the request is dropped. A single try then fails the smoke run
 * (tools/ci-smoke.js counts "screenshot failed" as fatal) although the page is fine.
 *
 * captureWindow() keeps the page awake for the capture, asks for a fresh frame (invalidate) and
 * tries again a few times before giving up. An empty image counts as a failed try too.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} wc            a webContents (capturePage, invalidate)
 * @param {object} [opts]
 * @param {number} [opts.attempts=4]
 * @param {number} [opts.waitMs=500]   pause before try n+1 is waitMs * n
 * @param {(msg: string) => void} [opts.log]
 * @param {(ms: number) => Promise<void>} [opts.wait]  test seam
 * @returns {Promise<{ image: object, attempts: number }>}
 */
async function captureWindow(wc, { attempts = 4, waitMs = 500, log = () => {}, wait = sleep } = {}) {
  if (!wc || typeof wc.capturePage !== 'function') throw new Error('no page to capture');
  let lastError = null;
  for (let n = 1; n <= attempts; n += 1) {
    try {
      // stayAwake: the page is not throttled while the capture waits for its frame.
      const image = await wc.capturePage(undefined, { stayHidden: false, stayAwake: true });
      if (image && !(typeof image.isEmpty === 'function' && image.isEmpty())) return { image, attempts: n };
      lastError = new Error('empty image');
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
    if (n < attempts) {
      log(`[Smoke] capture try ${n} failed (${lastError.message}); asking for a new frame`);
      try { if (typeof wc.invalidate === 'function') wc.invalidate(); } catch { /* the page may be gone */ }
      await wait(waitMs * n);
    }
  }
  throw lastError;
}

module.exports = { captureWindow };
