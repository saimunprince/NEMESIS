'use strict';

/**
 * A Node copy of the engine's tool -> permission map (jarvis-voice/jarvis_voice/skill_perms.py).
 *
 * The engine is Python and cannot be required from Node, so the skill developer CLI keeps
 * this copy. tests/node/skill-dev.test.js parses skill_perms.py as text and fails when the
 * two drift apart: change both together.
 *
 * Rules (same as the engine):
 *   - A skill that declared no permissions is unrestricted.
 *   - A skill that declared permissions may only use tools whose permission it declared,
 *     plus the harmless tools below. A tool the map does not know is denied (fail closed).
 */

const PERMISSIONS = ['read_files', 'write_files', 'shell', 'web', 'screen', 'memory', 'messages', 'devices', 'none'];
const NONE = 'none';

const HARMLESS = ['Skill', 'TodoWrite', 'ToolSearch', 'mcp__self__what_can_you_do'];

const APP_HARMLESS = [
  'play_media', 'media_control', 'open_info_panel', 'close_panel', 'show_screen', 'send_notification',
  'today_headline_print_tool', 'ask_user', 'end_session', 'load_skill',
];

// Built-in Claude Code / Agent SDK tools.
const BUILTIN = {
  Bash: 'shell',
  PowerShell: 'shell',
  BashOutput: 'shell',
  TaskOutput: 'shell',
  KillShell: 'shell',
  TaskStop: 'shell',
  Write: 'write_files',
  Edit: 'write_files',
  MultiEdit: 'write_files',
  NotebookEdit: 'write_files',
  Read: 'read_files',
  Grep: 'read_files',
  Glob: 'read_files',
  WebFetch: 'web',
  WebSearch: 'web',
};

// Tools on the engine's own MCP servers, by full SDK name.
const MCP = {
  mcp__research__deep_research: 'web',
  mcp__research__past_research: 'web',
  mcp__browser__browse_open: 'web',
  mcp__browser__browse_read: 'web',
  mcp__browser__browse_click: 'web',
  mcp__browser__browse_type: 'web',
  mcp__browser__browse_press: 'web',
  mcp__browser__browse_scroll: 'web',
  mcp__browser__browse_back: 'web',
  mcp__browser__browse_screenshot: 'web',
  mcp__browser__browse_close: 'web',
  mcp__memory__memory_remember: 'memory',
  mcp__memory__memory_recall: 'memory',
  mcp__memory__memory_forget: 'memory',
  mcp__phone__message_phone: 'messages',
  mcp__undo__undo_last_change: 'write_files',
  mcp__undo__list_recent_changes: 'read_files',
  // Word / Excel / PowerPoint files (jarvis_voice/documents.py).
  mcp__docs__make_word: 'write_files',
  mcp__docs__make_spreadsheet: 'write_files',
  mcp__docs__make_slides: 'write_files',
  mcp__docs__add_to_document: 'write_files',
  mcp__docs__read_document: 'read_files',
  // Pictures (jarvis_voice/images.py).
  mcp__images__make_image: 'web',
  mcp__images__edit_image: 'web',
  // The user's own notes folder (jarvis_voice/notes.py, plan R19).
  mcp__notes__notes_search: 'read_files',
  // Self-awareness (jarvis_voice/self_state.py): read-only.
  mcp__self__self_state: 'memory',
  mcp__self__my_work: 'memory',
  mcp__notes__notes_write: 'write_files',
  // Boards on USB (jarvis_voice/boards.py, docs/ARDUINO_SENSORS_PLAN.md A3).
  mcp__boards__board_list: 'devices',
  mcp__boards__board_read: 'devices',
  mcp__boards__board_set: 'devices',
};

// Whole MCP servers that belong to one permission.
const MCP_SERVERS = {
  computer: 'screen',
  memory: 'memory',
  whatsapp: 'messages',
  tasks: 'shell',
  // Phase F: the Hub's workspaces are on screen; the Jarvis Browser and the map reach the web.
  workspace: 'screen',
  jarvis_browser: 'web',
  geomap: 'web',
};

// The app's own tools (bridged under mcp__jarvis__), by bare name.
const APP = {
  web_search: 'web',
  take_screenshot: 'screen',
  look_at_camera: 'screen',
  show_visual: 'screen',
  memory: 'memory',
  recall: 'memory',
  remember: 'memory',
  forget: 'memory',
  correct_memory: 'memory',
  follow_up: 'memory',
  remember_photo: 'memory',
  remember_face: 'memory',
  query_recent_chat: 'memory',
  manage_notes: 'memory',
  manage_tasks: 'memory',
  agent_task: 'shell',
  agent_task_update: 'shell',
  agent_task_stop: 'shell',
  agent_task_resume: 'shell',
  agent_task_status: 'shell',
  send_message: 'messages',
  send_whatsapp: 'messages',
  whatsapp_send: 'messages',
  message_phone: 'messages',
  // Mail and calendar (the user's own mailbox; sending / adding asks the user on screen too).
  read_calendar: 'messages',
  add_calendar_event: 'messages',
  search_mail: 'messages',
  read_mail: 'messages',
  draft_mail: 'messages',
  send_mail: 'messages',
  // Meaning search over the folders the user chose to index (reads their files).
  search_my_documents: 'read_files',
  // Windows notifications (read only): other people's messages.
  what_did_i_miss: 'messages',
  // Mail reminders and calendar help (the user's own mailbox and calendar, read only).
  find_free_time: 'messages',
  meeting_prep: 'messages',
  track_reply: 'messages',
  snooze_mail: 'messages',
  mail_reminders: 'messages',
};

const APP_PREFIX = 'mcp__jarvis__';
// File tools that count as memory work when they touch the memory folder.
const MEMORY_FILE_TOOLS = ['Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep'];

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** Only known permission words, in the standard order, no repeats (skill_perms.clean). */
function clean(perms) {
  const seen = new Set((Array.isArray(perms) ? perms : []).filter((p) => typeof p === 'string').map((p) => p.trim()));
  const words = PERMISSIONS.filter((p) => seen.has(p));
  const real = words.filter((p) => p !== NONE);
  return real.length ? real : words;
}

/** The permission a tool needs, or null when the tool is not known (skill_perms.permission_for). */
function permissionFor(toolName, { inMemory = false } = {}) {
  const name = String(toolName || '');
  if (inMemory && MEMORY_FILE_TOOLS.includes(name)) return 'memory';
  if (has(BUILTIN, name)) return BUILTIN[name];
  if (has(MCP, name)) return MCP[name];
  if (name.startsWith(APP_PREFIX)) {
    const bare = name.slice(APP_PREFIX.length);
    if (has(APP, bare)) return APP[bare];
    if (bare.includes('whatsapp')) return 'messages';
    return null;
  }
  if (name.startsWith('mcp__')) {
    const server = name.slice('mcp__'.length).split('__')[0];
    // User-added MCP connectors (jarvis_voice/connectors.py): a program on this PC runs code; a server by URL is the web.
    if (server.startsWith('extl_')) return 'shell';
    if (server.startsWith('ext_')) return 'web';
    if (has(MCP_SERVERS, server)) return MCP_SERVERS[server];
    if (server.includes('memory')) return 'memory';
    if (server.includes('whatsapp')) return 'messages';
  }
  return null;
}

function isHarmless(name) {
  return HARMLESS.includes(name) || (name.startsWith(APP_PREFIX) && APP_HARMLESS.includes(name.slice(APP_PREFIX.length)));
}

/**
 * May a skill with these declared permissions use this tool? (skill_perms.allowed)
 * Note: like the engine, this is only consulted when the skill declared at least one permission.
 */
function allowed(toolName, perms, { inMemory = false } = {}) {
  const name = String(toolName || '');
  if (isHarmless(name)) return { allowed: true, reason: '' };
  const declared = new Set(clean(perms));
  const need = permissionFor(name, { inMemory });
  if (need === null) return { allowed: false, reason: `the tool ${name || 'unknown'} is not covered by any skill permission` };
  if (declared.has(need)) return { allowed: true, reason: '' };
  return { allowed: false, reason: `it did not declare ${need}` };
}

/** Every tool name the map knows (full SDK names), with the permission it needs (null = harmless). */
function knownTools() {
  const out = [];
  for (const name of HARMLESS) out.push({ tool: name, permission: null });
  for (const bare of APP_HARMLESS) out.push({ tool: APP_PREFIX + bare, permission: null });
  for (const [name, perm] of Object.entries(BUILTIN)) out.push({ tool: name, permission: perm });
  for (const [name, perm] of Object.entries(MCP)) out.push({ tool: name, permission: perm });
  for (const [bare, perm] of Object.entries(APP)) out.push({ tool: APP_PREFIX + bare, permission: perm });
  return out;
}

module.exports = {
  PERMISSIONS, HARMLESS, APP_HARMLESS, BUILTIN, MCP, MCP_SERVERS, APP, APP_PREFIX, MEMORY_FILE_TOOLS,
  clean, permissionFor, isHarmless, allowed, knownTools,
};
