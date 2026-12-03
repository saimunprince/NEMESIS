'use strict';
/**
 * Argument checks for the IPC channels that used to take their payload as it arrived
 * (docs/IPC_CHANNELS.md "Validation: no", and the riskiest "partial" ones).
 *
 * Each function takes the raw argument, throws `ValidationError` (validate.js) when it is the
 * wrong type, shape or size, and returns the cleaned value. The caps are well above anything the
 * renderer sends today (vendor bundle and src/renderer were read for each channel), so valid
 * calls are never refused; they only stop junk, prototype keys and disk-filling payloads.
 *
 * Pure: no Electron, no disk.
 */
const V = require('./validate');

const { ValidationError } = V;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const LINE_BREAK_OR_NUL = /[\r\n\0]/;

/** The usual "invalid" reply for handlers that answer `{ success }`. */
function invalidReply(err) {
  return { success: false, error: 'invalid_input', field: err.field, code: err.code };
}

/**
 * A JSON-safe value: serialisable, no own `__proto__` / `constructor` / `prototype` key at any
 * depth, and at most `maxChars` characters once serialised. One pass over the whole value, so
 * there is no node limit (large note or memory lists are fine).
 */
function jsonValue(value, { field = 'value', maxChars = 1_000_000 } = {}) {
  let forbidden = false;
  let text;
  try {
    text = JSON.stringify(value, (key, val) => {
      if (V.FORBIDDEN_KEYS.has(key)) forbidden = true;
      return val;
    });
  } catch {
    throw new ValidationError('not_json', field);
  }
  if (forbidden) throw new ValidationError('forbidden_key', field);
  if (text === undefined) throw new ValidationError('not_json', field);
  if (text.length > maxChars) throw new ValidationError('too_large', field);
  return value;
}

// ─── main.js: local JSON stores (jsonPair save-* channels) ───────────────────

/** One imported folder: an absolute path string, or `{ path, name? }`. */
function importedFolderItem(item, i) {
  const field = `folders[${i}]`;
  if (typeof item === 'string') return V.localPathArg(item, { field });
  const obj = V.objectArg(item, { field, optional: false });
  V.localPathArg(obj.path, { field: `${field}.path` });
  V.stringArg(obj.name, { field: `${field}.name`, max: 260, optional: true });
  return obj;
}

/**
 * Shape and size of each local JSON store. Sizes are serialised characters. The renderer sends
 * arrays for lists and plain objects for settings; `null` / `undefined` mean "write the default".
 */
const JSON_STORES = Object.freeze({
  'save-memories': { shape: 'array', maxChars: 10_000_000, maxItems: 50_000 },
  'save-user-profile': { shape: 'object', maxChars: 500_000 },
  'save-dashboard-settings': { shape: 'object', maxChars: 200_000 },
  'save-history': { shape: 'array', maxChars: 25_000_000, maxItems: 10_000 },
  'save-history-settings': { shape: 'object', maxChars: 50_000 },
  'save-contacts': { shape: 'array', maxChars: 5_000_000, maxItems: 20_000 },
  'save-notes': { shape: 'array', maxChars: 20_000_000, maxItems: 50_000 },
  'save-tasks': { shape: 'array', maxChars: 10_000_000, maxItems: 50_000 },
  'save-imported-folders': { shape: 'array', maxChars: 300_000, maxItems: 200, item: importedFolderItem },
  'save-custom-models': { shape: 'object', maxChars: 1_000_000 },
  'save-sub-agent-config': { shape: 'object', maxChars: 20_000 },
});

function checkJsonStore(channel, data) {
  const spec = JSON_STORES[channel];
  if (!spec) throw new ValidationError('unknown_store', 'channel');
  if (data === undefined || data === null) return data;
  if (spec.shape === 'array') {
    V.arrayArg(data, { field: 'data', max: spec.maxItems });
    if (spec.item) data.forEach((item, i) => spec.item(item, i));
  } else if (!V.isPlainObject(data)) {
    throw new ValidationError('not_object', 'data');
  }
  return jsonValue(data, { field: 'data', maxChars: spec.maxChars });
}

// ─── main.js: account, keys, settings, windows ───────────────────────────────

/** auth-save: a small plain object (the renderer sends the stored view plus `approved`). */
function authPatch(raw) {
  const patch = V.objectArg(raw);
  V.stringArg(patch.email, { field: 'email', max: 320, optional: true });
  return jsonValue(patch, { field: 'patch', maxChars: 20_000 });
}

/**
 * save-*-token / register-vertex-token: a string or `{ key }` / `{ token }`; '' clears. Pasted
 * keys often end in a line break, so outer white space is dropped; a break inside is refused.
 */
function keyText(raw, { field = 'key', max = 4096 } = {}) {
  const value = raw !== null && typeof raw === 'object' ? (() => { const o = V.objectArg(raw); return o.key ?? o.token; })() : raw;
  if (value === undefined || value === null) return '';
  const s = V.stringArg(value, { field, max }).trim();
  if (LINE_BREAK_OR_NUL.test(s)) throw new ValidationError('bad_format', field);
  return s;
}

/** save-voice-assistant-mode / save-voice-provider: a short word, plain or `{ [prop]: word }`. */
function settingWord(raw, prop) {
  const value = raw !== null && typeof raw === 'object' ? V.objectArg(raw)[prop] : raw;
  if (value === undefined || value === null || value === '') return undefined;
  return V.stringArg(value, { field: prop, max: 40, pattern: /^[A-Za-z0-9_.-]+$/ });
}

/** set-wake-word-name: the extra wake name, plain or `{ name }`. */
function wakeName(raw) {
  const value = raw !== null && typeof raw === 'object' ? V.objectArg(raw).name : raw;
  if (value === undefined || value === null) return '';
  const s = V.stringArg(value, { field: 'name', max: 200 });
  if (CONTROL_CHARS.test(s)) throw new ValidationError('bad_format', 'name');
  return s.trim();
}

/** write-bootstrap-file: `{ filename, content }`; the 3-name allowlist stays in main.js. */
function bootstrapFile(raw) {
  const args = V.objectArg(raw, { optional: false });
  const filename = V.stringArg(args.filename, { field: 'filename', max: 64 });
  const content = V.stringArg(args.content, { field: 'content', max: 2_000_000, optional: true }) ?? '';
  return { filename, content };
}

/** open-info-panel: `{ panelId, title, content, theme }` and similar; whole object capped. */
function infoPanelArgs(raw) {
  const data = V.objectArg(raw, { optional: false });
  const id = data.panelId ?? data.id;
  if (typeof id !== 'string' && typeof id !== 'number') throw new ValidationError('required', 'panelId');
  const panelId = String(id).trim();
  if (!panelId || panelId.length > 200 || CONTROL_CHARS.test(panelId)) throw new ValidationError('bad_format', 'panelId');
  V.stringArg(data.title, { field: 'title', max: 1000, optional: true });
  V.stringArg(data.theme, { field: 'theme', max: 40, optional: true });
  jsonValue(data, { field: 'data', maxChars: 2_000_000 });
  return { data, panelId };
}

/** open-neural-browser: an http(s) URL (plain or `{ url }`), or nothing for an empty browser. */
function browserUrl(raw) {
  const value = raw !== null && typeof raw === 'object' ? V.objectArg(raw).url : raw;
  if (value === undefined || value === null || value === '') return '';
  return V.urlArg(value, { field: 'url', max: 4096 });
}

/** phone:revoke: the subscription id the phone panel shows. */
function phoneId(raw) {
  return V.stringArg(raw, { field: 'id', min: 1, max: 200, pattern: /^[\w.:@-]+$/ });
}

/** fetch-dashboard-data: `{ interests }` as a list of short topics or one string. */
function dashboardTopics(raw) {
  const args = V.objectArg(raw);
  const interests = args.interests;
  if (interests === undefined || interests === null || interests === '') return 'Tech';
  if (Array.isArray(interests)) {
    V.arrayArg(interests, { field: 'interests', max: 50 });
    return interests.map((t, i) => V.stringArg(t, { field: `interests[${i}]`, max: 100 })).join(', ') || 'Tech';
  }
  return V.stringArg(interests, { field: 'interests', max: 2000 });
}

// ─── system-handlers.js ───────────────────────────────────────────────────────

const COMMAND_ID = /^[\w.:-]{1,128}$/;

/** system-exec-command. The deny list (command-policy) and the workingDir checks stay in the handler. */
function execArgs(raw) {
  const args = V.objectArg(raw, { optional: false });
  const command = V.stringArg(args.command, { field: 'command', min: 1, max: 32_000 });
  if (command.includes('\0')) throw new ValidationError('bad_format', 'command');
  const commandId = V.stringArg(args.commandId, { field: 'commandId', pattern: COMMAND_ID, optional: true });
  const workingDir = args.workingDir === '' ? undefined
    : V.stringArg(args.workingDir, { field: 'workingDir', max: 1024, optional: true });
  const timeout = V.numberArg(args.timeout, { field: 'timeout', min: 0, max: 3_600_000, optional: true, allowString: true });
  return { command, commandId, workingDir, timeout };
}

function cancelArgs(raw) {
  const args = V.objectArg(raw, { optional: false });
  return { commandId: V.stringArg(args.commandId, { field: 'commandId', pattern: COMMAND_ID }) };
}

function webSearchArgs(raw) {
  const args = V.objectArg(raw, { optional: false });
  const query = V.stringArg(args.query, { field: 'query', max: 2000 }).trim();
  if (!query) throw new ValidationError('required', 'query');
  return { query };
}

/** clipboard-write: `{ text?, html?, image? }`; image must be a data:image URL. */
function clipboardArgs(raw) {
  const args = V.objectArg(raw, { optional: false });
  const text = V.stringArg(args.text, { field: 'text', max: 10_000_000, optional: true });
  const html = V.stringArg(args.html, { field: 'html', max: 10_000_000, optional: true });
  const image = V.stringArg(args.image, { field: 'image', max: 40_000_000, optional: true });
  if (image && !/^data:image\/[a-z0-9.+-]+;base64,/i.test(image)) throw new ValidationError('bad_format', 'image');
  return { text, html, image };
}

const IMAGE_TYPES = [
  { ext: 'png', test: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { ext: 'jpg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', test: (b) => b.length > 6 && b.toString('latin1', 0, 4) === 'GIF8' },
  { ext: 'webp', test: (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
];
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

/** save-image: `{ base64Data }` (raw base64 or a data:image URL) that decodes to a real image. */
function imageArgs(raw) {
  const args = V.objectArg(raw, { optional: false });
  const data = V.stringArg(args.base64Data, { field: 'base64Data', min: 1, max: Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 100 });
  const body = data.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(body)) throw new ValidationError('bad_format', 'base64Data');
  const buffer = Buffer.from(body, 'base64');
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) throw new ValidationError('bad_size', 'base64Data');
  const type = IMAGE_TYPES.find((t) => t.test(buffer));
  if (!type) throw new ValidationError('not_image', 'base64Data');
  return { buffer, ext: type.ext };
}

/** send-notification: `{ title?, body?, icon? }`; long text is cut for display. */
function notificationArgs(raw) {
  const args = V.objectArg(raw);
  const title = V.stringArg(args.title, { field: 'title', max: 10_000, optional: true });
  const body = V.stringArg(args.body, { field: 'body', max: 100_000, optional: true });
  const icon = V.stringArg(args.icon, { field: 'icon', max: 1024, optional: true });
  return { title: title ? title.slice(0, 256) : title, body: body ? body.slice(0, 4000) : body, icon };
}

/** visual-hub-capture: the on-screen rectangle in CSS px. */
function captureRect(raw) {
  const rect = V.objectArg(raw, { optional: false });
  const coord = (f) => V.numberArg(rect[f], { field: f, min: -100_000, max: 100_000 });
  const size = (f) => V.numberArg(rect[f], { field: f, min: 0, max: 100_000 });
  return { x: coord('x'), y: coord('y'), width: size('width'), height: size('height') };
}

/** visual-hub-capture-page: model-written HTML plus the view size; the service clamps sizes. */
function capturePageArgs(raw) {
  const args = V.objectArg(raw, { optional: false });
  const html = V.stringArg(args.html, { field: 'html', min: 1, max: 1_500_000 });
  const width = V.numberArg(args.width, { field: 'width', min: 0, max: 100_000, optional: true, allowString: true });
  const height = V.numberArg(args.height, { field: 'height', min: 0, max: 100_000, optional: true, allowString: true });
  const title = V.stringArg(args.title, { field: 'title', max: 1000, optional: true });
  return { html, width, height, title };
}

const WINDOW_ACTIONS = ['minimize', 'maximize', 'close', 'fullscreen'];
function windowAction(raw) {
  const args = V.objectArg(raw, { optional: false });
  return V.enumArg(args.action, WINDOW_ACTIONS, { field: 'action' });
}

// ─── desktop-manager.js: mouse and scroll ────────────────────────────────────

const MOUSE_BUTTONS = ['left', 'right', 'middle'];
const coordinate = (value, field, optional = false) => V.numberArg(value, { field, min: -100_000, max: 100_000, optional });
const mouseButton = (value) => V.enumArg(value, MOUSE_BUTTONS, { field: 'button', optional: true }) || 'left';
/** An optional x / y pair: both or neither. */
function optionalPoint(args) {
  const x = coordinate(args.x, 'x', true);
  const y = coordinate(args.y, 'y', true);
  if ((x === undefined) !== (y === undefined)) throw new ValidationError('required', x === undefined ? 'x' : 'y');
  return { x, y };
}

const desktop = {
  move(raw) {
    const args = V.objectArg(raw, { optional: false });
    return { x: coordinate(args.x, 'x'), y: coordinate(args.y, 'y'), smooth: Boolean(V.boolArg(args.smooth, { field: 'smooth' })) };
  },
  click(raw) {
    const args = V.objectArg(raw);
    return { ...optionalPoint(args), button: mouseButton(args.button), doubleClick: Boolean(V.boolArg(args.doubleClick, { field: 'doubleClick' })) };
  },
  drag(raw) {
    const args = V.objectArg(raw, { optional: false });
    return {
      startX: coordinate(args.startX, 'startX'),
      startY: coordinate(args.startY, 'startY'),
      endX: coordinate(args.endX, 'endX'),
      endY: coordinate(args.endY, 'endY'),
      button: mouseButton(args.button),
    };
  },
  toggle(raw) {
    const args = V.objectArg(raw);
    return { down: Boolean(V.boolArg(args.down, { field: 'down' })), button: mouseButton(args.button) };
  },
  scroll(raw) {
    const args = V.objectArg(raw, { optional: false });
    return {
      direction: V.enumArg(args.direction, ['up', 'down'], { field: 'direction' }),
      amount: V.numberArg(args.amount, { field: 'amount', min: 1, max: 100, integer: true, optional: true }) || 5,
      ...optionalPoint(args),
    };
  },
};

// ─── voice-beta-handlers.js ───────────────────────────────────────────────────
// The manager clips and pattern-checks each field itself; these only refuse wrong types and
// sizes far above the manager's own caps, before anything is read.

const optText = (args, field, max) => V.stringArg(args[field], { field, max, optional: true });
const VOICE_BETA = Object.freeze({
  'voice-beta:start': (a) => {
    if (a.character !== undefined && a.character !== null) V.objectArg(a.character, { field: 'character' });
    if (a.agent !== undefined && a.agent !== null) V.objectArg(a.agent, { field: 'agent' });
    jsonValue(a, { field: 'args', maxChars: 4_000_000 });
  },
  'voice-beta:work-task': (a) => {
    optText(a, 'desk', 64); optText(a, 'task', 64); optText(a, 'text', 200_000);
    optText(a, 'userName', 500); optText(a, 'intent', 32);
  },
  'voice-beta:web-search': (a) => { optText(a, 'query', 4000); },
  'voice-beta:check-provider': (a) => { optText(a, 'provider', 40); optText(a, 'key', 4096); optText(a, 'url', 4096); },
  'voice-beta:ollama-models': (a) => { optText(a, 'url', 4096); },
  'voice-beta:stage-files': (a) => {
    const files = V.arrayArg(a.files, { field: 'files', max: 5 });
    files.forEach((f, i) => {
      const file = V.objectArg(f, { field: `files[${i}]`, optional: false });
      V.stringArg(file.data, { field: `files[${i}].data`, max: 72_000_000 });
      V.stringArg(file.name, { field: `files[${i}].name`, max: 1024, optional: true });
      V.stringArg(file.mimeType, { field: `files[${i}].mimeType`, max: 200, optional: true });
    });
  },
  'voice-beta:forget-session': (a) => { optText(a, 'id', 200); },
  'voice-beta:visual-run': (a) => { optText(a, 'run', 64); optText(a, 'kind', 32); optText(a, 'system', 200_000); optText(a, 'prompt', 1_000_000); },
  'voice-beta:visual-warm': (a) => { optText(a, 'kind', 32); optText(a, 'system', 200_000); },
  'voice-beta:world-run': (a) => { optText(a, 'run', 64); optText(a, 'system', 200_000); optText(a, 'prompt', 600_000); },
  'voice-beta:soul-think': (a) => {
    optText(a, 'run', 64); optText(a, 'mode', 32); optText(a, 'system', 200_000); optText(a, 'prompt', 600_000);
    const images = V.arrayArg(a.images, { field: 'images', max: 8, optional: true }) || [];
    images.forEach((img, i) => {
      if (typeof img === 'string') V.stringArg(img, { field: `images[${i}]`, max: 8_000_000 });
      else jsonValue(V.objectArg(img, { field: `images[${i}]`, optional: false }), { field: `images[${i}]`, maxChars: 8_000_000 });
    });
  },
});

/** Every voice-beta channel: a plain object (or nothing), plus the per-channel checks above. */
function voiceBetaArgs(channel, raw) {
  const args = V.objectArg(raw);
  const check = VOICE_BETA[channel];
  if (check) check(args);
  return args;
}

module.exports = {
  invalidReply,
  jsonValue,
  JSON_STORES,
  checkJsonStore,
  authPatch,
  keyText,
  settingWord,
  wakeName,
  bootstrapFile,
  infoPanelArgs,
  browserUrl,
  phoneId,
  dashboardTopics,
  execArgs,
  cancelArgs,
  webSearchArgs,
  clipboardArgs,
  imageArgs,
  notificationArgs,
  captureRect,
  capturePageArgs,
  windowAction,
  desktop,
  voiceBetaArgs,
  VOICE_BETA,
};
