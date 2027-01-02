'use strict';
// Reminders while Jarvis is closed (EL-21): which scheduler this system has. os-reminders.js and
// main.js ask schedulerKind() instead of which OS this is.
//
//   'task-scheduler'  Windows: \Jarvis\reminder-<id> tasks (os-reminders.js)
//   'systemd-user'    Linux: systemd user timers in ~/.config/systemd/user (os-reminders.js)
//   null              none: in-app reminders only

const { current } = require('./index');

const KINDS = Object.freeze({ windows: 'task-scheduler', linux: 'systemd-user' });

/** @param {{ os: string }} [desc] */
function schedulerKind(desc = current()) {
  return Object.prototype.hasOwnProperty.call(KINDS, desc.os) ? KINDS[desc.os] : null;
}

module.exports = { schedulerKind, KINDS };
