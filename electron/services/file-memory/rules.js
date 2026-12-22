// Yaadash ki hidayat jo dimagh ko milti hai. Apna koi matn nahi: sirf official.js
// ke tukre jor kar.
//
//   New (Claude Agent SDK)  → buildAgentRules: "# Memory" (Write tool, asal folder)
//                              + SDK docs ka system-reminder wala jumla. MEMORY.md
//                              SDK KHUD pehle user message mein laata hai.

'use strict';

const official = require('./official');

/**
 * New voice ke system prompt ka memory hissa (SDK custom prompt par ye hissa khud nahi bhejta).
 * @param {{ dir: string }} input  account ka asal folder
 */
function buildAgentRules({ dir }) {
  return `${official.memorySection({ dir })}\n\n${official.SYSTEM_REMINDER_NOTE}`;
}

module.exports = { buildAgentRules };
