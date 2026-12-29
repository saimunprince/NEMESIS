'use strict';
/**
 * The IPC sender gate (installed by main.js before any handler registers).
 *
 * Every IPC handler in the app is registered through ipcMain, so both registration methods are wrapped
 * once. A request is served only when
 *   1. it comes from the top frame of one of the app's own pages (`trusted(event)`, main.js), and
 *   2. the held gate lets the channel through (`held`: Face Lock closed or signed out,
 *      services/held-channels.js), and
 *   3. every other rule does (`rules`: People's rules, services/identity/channel-rules.js).
 * Each is `(channel) => null | refusal`; the first refusal is the answer and the handler never runs.
 *
 * The cockpit link reads through a fixed few of these handlers (services/cockpit-link/page-calls.js):
 * it is offered the handler with the rules already in front of it.
 */
function installSenderGate({ ipcMain, trusted, refuse = () => {}, held = null, rules = [], offer = () => {} }) {
  const heldNow = (channel) => {
    if (!held) return null;
    // A held gate that cannot be asked refuses: the lock never opens by a fault.
    try { return held(channel); } catch { return { ok: false, success: false, code: 'locked' }; }
  };
  const refusedBy = (channel) => {
    const stop = heldNow(channel);
    if (stop) return stop;
    for (const rule of rules) {
      let no = null;
      try { no = rule(channel); } catch { no = null; }
      if (no) return no;
    }
    return null;
  };
  const handleRaw = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => {
    const run = (event, ...args) => {
      const no = refusedBy(channel);
      if (no) return no;
      return listener(event, ...args);
    };
    offer(channel, run);
    return handleRaw(channel, (event, ...args) => {
      if (!trusted(event)) { refuse(channel, event); throw new Error('Not allowed from this page.'); }
      return run(event, ...args);
    });
  };
  const onRaw = ipcMain.on.bind(ipcMain);
  // One-way messages: People's rules never applied to them and still do not; the held gate does.
  ipcMain.on = (channel, listener) => onRaw(channel, (event, ...args) => {
    if (!trusted(event)) { refuse(channel, event); try { event.returnValue = null; } catch { /* async */ } return undefined; }
    if (heldNow(channel)) { try { event.returnValue = null; } catch { /* async */ } return undefined; }
    return listener(event, ...args);
  });
  return { refusedBy };
}

module.exports = { installSenderGate };
