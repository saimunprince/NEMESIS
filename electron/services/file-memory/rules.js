'use strict';
// Written from docs/cleanroom/stores.md (clean-room, 24 Dec 2026).
//
// The memory part of the brain's system prompt: the "# Memory" section followed by the note
// about system reminders.

const { memorySection, SYSTEM_REMINDER_NOTE } = require('./official');

function buildAgentRules({ dir } = {}) {
  return [memorySection({ dir }), SYSTEM_REMINDER_NOTE].join('\n\n');
}

module.exports = { buildAgentRules };
