'use strict';
/**
 * Plan S6: offer the brain only the app tools that can work right now. With no mail account
 * connected the mail tools are left out of the tool list; with no account and no calendar file
 * the calendar tools too; with Home Assistant not connected the smart-home tools; with Boards off
 * (Settings > Devices, docs/ARDUINO_SENSORS_PLAN.md) the board tools. A smaller list
 * is a smaller prompt (cost, a little speed) and the brain does not try a tool that only says
 * "not connected". Worked out once when a conversation starts, so it never changes inside one.
 * When a service cannot say, nothing is left out (the tool itself still answers "not connected").
 */

const MAIL_TOOLS = ['search_mail', 'read_mail', 'draft_mail', 'send_mail', 'track_reply', 'snooze_mail', 'mail_reminders', 'add_calendar_event'];
const CALENDAR_TOOLS = ['read_calendar', 'find_free_time', 'meeting_prep'];
const HOME_TOOLS = ['home_state', 'home_action'];
const BOARD_TOOLS = ['board_list', 'board_read', 'board_set'];
const MEMORY_CORRECT_TOOLS = ['correct_memory'];

/** The names of the tools that cannot work now. */
function unavailableTools({ mail, home, boards } = {}) {
  const out = new Set();
  try {
    const s = mail?.status?.();
    if (s && Array.isArray(s.providers)) {
      const account = s.providers.some((p) => p && p.connected);
      if (!account) {
        MAIL_TOOLS.forEach((name) => out.add(name));
        if (!(Number(s.icsCalendars) > 0)) CALENDAR_TOOLS.forEach((name) => out.add(name));
      }
    }
  } catch { /* unknown: offer them */ }
  try {
    const s = home?.status?.();
    if (s && typeof s.configured === 'boolean' && !s.configured) HOME_TOOLS.forEach((name) => out.add(name));
  } catch { /* unknown: offer them */ }
  try {
    // Off by default: the board tools are offered only once the user switched Boards on.
    if (boards && typeof boards.isEnabled === 'function' && !boards.isEnabled()) BOARD_TOOLS.forEach((name) => out.add(name));
  } catch { /* unknown: offer them */ }
  return out;
}

/**
 * Intelligence plan I2 (off by default): `correct_memory` is offered only while the memory store's
 * "Corrections" switch is on. No store, or it cannot say: the tool is left out. Returns the same set.
 */
function withMemoryTools(unavailable, memory) {
  const out = unavailable instanceof Set ? unavailable : new Set();
  let on = false;
  try { on = Boolean(memory && typeof memory.correctionsEnabled === 'function' && memory.correctionsEnabled() === true); } catch { on = false; }
  if (!on) MEMORY_CORRECT_TOOLS.forEach((name) => out.add(name));
  return out;
}

module.exports = { unavailableTools, withMemoryTools, MAIL_TOOLS, CALENDAR_TOOLS, HOME_TOOLS, BOARD_TOOLS, MEMORY_CORRECT_TOOLS };
