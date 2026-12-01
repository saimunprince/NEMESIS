'use strict';
/**
 * Usage records for the owner, in the project's `events` table: the app being opened, onboarding
 * steps, "how did you find us", the character people pick, and the onboarding contact form.
 * They are sent quietly in the background; when the PC is offline they are dropped, never retried
 * in a loop and never shown to the user.
 */
const MAX_DATA_CHARS = 4000;

function createEvents({ getProject, getToken, appVersion, deviceId, log = console }) {
  let warned = false;
  return function record(kind, data) {
    const project = getProject();
    if (!project) return;
    let payload = null;
    try {
      const text = JSON.stringify(data ?? null);
      payload = text && text.length <= MAX_DATA_CHARS ? JSON.parse(text) : { truncated: true };
    } catch { payload = null; }
    (async () => {
      const token = await getToken().catch(() => null);
      const res = await fetch(`${project.url}/rest/v1/events`, {
        method: 'POST',
        headers: { apikey: project.key, 'Content-Type': 'application/json', Prefer: 'return=minimal', ...(token ? { Authorization: `Bearer ${token}` } : null) },
        body: JSON.stringify({ kind: String(kind).slice(0, 40), data: payload, device_id: deviceId() || null, app_version: appVersion, platform: process.platform }),
      });
      if (!res.ok && !warned) { warned = true; log.warn('[Events] not recorded: HTTP', res.status); }
    })().catch(() => { /* offline: nothing to do */ });
  };
}

module.exports = { createEvents };
