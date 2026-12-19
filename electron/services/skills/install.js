'use strict';

/**
 * Plan R14: install a skill from a name on a small built-in list, or from a GitHub link.
 * (Idea seen in the Roamies README only; no code or assets taken. Written fresh for Jarvis.)
 *
 * Flow
 *   preview(source)  downloads ONE file, the skill's SKILL.md, over HTTPS, checks it and keeps it
 *                    in memory under a one-time token. Nothing is written.
 *   install(token)   asks the user in Jarvis's own window (main process, the page cannot press it)
 *                    and only then writes the skill through the library's own `save`, the same path
 *                    and checks as a skill the user writes, plus a `.source.json` marker saying where
 *                    it came from. The renderer never sends the skill's text: what is installed is
 *                    exactly what was previewed.
 *
 * Rules
 *   - Off by default: the switch `webInstall` in <userData>/skills-install.json.
 *   - Refused in local-only mode (and the network guard of local-only.js would refuse it too).
 *   - HTTPS only. GitHub only: a github.com link is turned into its raw.githubusercontent.com
 *     address, and a file is only accepted when the last address after redirects is on that host.
 *     The download goes through safe-fetch.js (public addresses only, redirects checked by hand).
 *   - One file, at most MAX_BYTES, within TIMEOUT_MS (first values, not measured). Scripts and other
 *     files of the skill's folder are never fetched.
 *   - Only name, description, when_to_use, version, permissions and requires are kept. Every other
 *     front matter key (hooks, allowed-tools, model, ...) is dropped and listed in the preview.
 *   - A permission word Jarvis does not know refuses the install: dropping it could leave the skill
 *     with no declared limits at all.
 *   - A skill from the web is untrusted. The engine reads the marker. Its description and
 *     when_to_use sit in the brain's skill list on every turn, so while a web skill is turned on,
 *     every turn is treated as holding outside content (jarvis-voice agent_gate.py
 *     `_listed_web_skill`), and opening it does the same (`_skill_opened`): every command, file
 *     change, background task or schedule needs the user's approval on screen. Its text never
 *     authorises an action; otherwise it runs under the same rules as the user's skills.
 *   - The list text (description, when_to_use) is shown in the preview and in the dialog, and an
 *     install is refused when injection-scan flags it (`listing_flagged`): that text is read on
 *     every turn, not only when the skill is opened.
 *
 * No Electron in this file: the fetch, the confirmation and the local-only check come in as options.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  splitSkill, slugify, isValidName, parsePermissions, parseManifest, cleanRequires, parseVersion,
  MAX_DESCRIPTION_CHARS, MAX_WHEN_CHARS, ORIGIN_FILE,
} = require('./library');

const SETTINGS_FILE = 'skills-install.json';
// First values, not measured: a SKILL.md is a few KB; 256 KB leaves room for long reference text.
const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 15 * 1000;
const MAX_REDIRECTS = 3;
// A preview waits this long for the user's answer (first value).
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 5;
const MAX_BODY_CHARS = 200000;
const MAX_SOURCE_CHARS = 2000;
const PREVIEW_BODY_CHARS = 1200;
const RAW_HOST = 'raw.githubusercontent.com';
const GITHUB_HOSTS = new Set(['github.com', 'www.github.com']);
const SEGMENT = /^[A-Za-z0-9._-]{1,100}$/;
const SKILL_FILE_RE = /^skill\.md$/i;
// Keys that are installed. Everything else in the front matter is dropped (and named in the preview).
const KEPT_KEYS = new Set(['name', 'description', 'when_to_use', 'version', 'permissions', 'requires']);

/**
 * Known names → GitHub links. Empty on purpose: Jarvis bundles no third-party content, and no
 * Jarvis-owned skill is published yet. Tests pass their own list.
 */
const KNOWN_SKILLS = Object.freeze({});

const clip = (text, limit) => {
  const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return value.length <= limit ? value : `${value.slice(0, limit - 1).trimEnd()}…`;
};
const scalar = (value) => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '');
const fail = (code, message = '') => ({ ok: false, code, ...(message ? { message } : {}) });

/** Path segments of a URL, decoded and checked (no "..", no slashes or odd characters). null = bad. */
function segmentsOf(pathname) {
  const out = [];
  for (const piece of String(pathname || '').split('/')) {
    if (!piece) continue;
    let value;
    try { value = decodeURIComponent(piece); } catch { return null; }
    if (!SEGMENT.test(value) || value === '.' || value === '..') return null;
    out.push(value);
    if (out.length > 30) return null;
  }
  return out;
}

/**
 * What the user typed → the raw address of one SKILL.md, or a refusal code.
 *   weekly-report                                     a name on the known list
 *   https://github.com/<owner>/<repo>                 SKILL.md at the top of the default branch
 *   https://github.com/<owner>/<repo>/tree/<ref>/<dir>
 *   https://github.com/<owner>/<repo>/blob/<ref>/<dir>/SKILL.md
 *   https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<dir>/SKILL.md
 * "github.com/..." without a scheme is read as https. http:// is refused.
 * @returns {{ ok: true, url: string, nameHint: string, via: 'link'|'name', link: string } | { ok: false, code: string }}
 */
function parseSource(raw, known = KNOWN_SKILLS) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return fail('empty');
  if (text.length > MAX_SOURCE_CHARS) return fail('bad_link');
  if (/^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/.test(text)) {
    const key = slugify(text);
    const list = known && typeof known === 'object' ? known : {};
    const link = Object.prototype.hasOwnProperty.call(list, key) ? list[key] : null;
    if (typeof link !== 'string') return fail('unknown_name');
    const found = parseSource(link, {});
    return found.ok ? { ...found, via: 'name', nameHint: key } : found;
  }
  let candidate = text;
  if (/^http:\/\//i.test(candidate)) return fail('https_only');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
    if (/^(?:www\.)?github\.com\//i.test(candidate) || candidate.toLowerCase().startsWith(`${RAW_HOST}/`)) candidate = `https://${candidate}`;
    else return fail('bad_link');
  }
  let url;
  try { url = new URL(candidate); } catch { return fail('bad_link'); }
  if (url.protocol !== 'https:') return fail('https_only');
  if (url.username || url.password || (url.port && url.port !== '443')) return fail('bad_link');
  const host = url.hostname.toLowerCase();
  if (!GITHUB_HOSTS.has(host) && host !== RAW_HOST) return fail('not_github');
  const parts = segmentsOf(url.pathname);
  if (!parts) return fail('bad_link');

  const build = (owner, repo, rest) => `https://${RAW_HOST}/${[owner, repo, ...rest].map(encodeURIComponent).join('/')}`;
  if (host === RAW_HOST) {
    if (parts.length < 4 || !SKILL_FILE_RE.test(parts[parts.length - 1])) return fail('not_skill_file');
    const [owner, repo, ...rest] = parts;
    const hint = parts.length > 4 ? parts[parts.length - 2] : repo;
    return { ok: true, url: build(owner, repo, rest), nameHint: slugify(hint), via: 'link', link: url.href };
  }
  if (parts.length < 2) return fail('not_skill_link');
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!SEGMENT.test(repo)) return fail('bad_link');
  const rest = parts.slice(2);
  if (!rest.length) return { ok: true, url: build(owner, repo, ['HEAD', 'SKILL.md']), nameHint: slugify(repo), via: 'link', link: url.href };
  if (rest[0] === 'tree' && rest.length >= 2) {
    const ref = rest.slice(1);
    const withFile = SKILL_FILE_RE.test(ref[ref.length - 1]) ? ref : [...ref, 'SKILL.md'];
    // The folder that holds SKILL.md names the skill; at the top of the repo, the repo does.
    const hint = withFile.length > 2 ? withFile[withFile.length - 2] : repo;
    return { ok: true, url: build(owner, repo, withFile), nameHint: slugify(hint), via: 'link', link: url.href };
  }
  if (rest[0] === 'blob' && rest.length >= 3) {
    const ref = rest.slice(1);
    if (!SKILL_FILE_RE.test(ref[ref.length - 1])) return fail('not_skill_file');
    const hint = ref.length > 2 ? ref[ref.length - 2] : repo;
    return { ok: true, url: build(owner, repo, ref), nameHint: slugify(hint), via: 'link', link: url.href };
  }
  return fail('not_skill_link');
}

/**
 * Download one SKILL.md. Never throws.
 * @param {string} url  an address from parseSource
 * @param {{ fetchImpl: Function, timeoutMs?: number, maxBytes?: number }} options
 */
async function fetchSkillText(url, { fetchImpl, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
  if (typeof fetchImpl !== 'function') return fail('download_failed', 'No download is possible here.');
  let res;
  try {
    res = await fetchImpl(
      { url, method: 'GET', headers: { accept: 'text/plain, text/markdown;q=0.9, */*;q=0.1', 'user-agent': 'JarvisSkillInstall/1.0' } },
      { timeoutMs, maxBytes, maxRedirects: MAX_REDIRECTS, raw: true },
    );
  } catch (err) {
    return fail('download_failed', clip(err && err.message, 200));
  }
  if (!res || res.success !== true) {
    const code = String((res && res.code) || '');
    const status = Number(res && res.status) || 0;
    if (code === 'local_only_refused') return fail('local_only');
    if (code === 'too_large') return fail('too_large');
    if (code === 'timeout') return fail('timeout');
    if (status === 404) return fail('not_found');
    return fail('download_failed', clip((res && res.error) || code || `status ${status}`, 200));
  }
  let finalHost = '';
  try { finalHost = new URL(String(res.url || url)).hostname.toLowerCase(); } catch { finalHost = ''; }
  if (finalHost !== RAW_HOST) return fail('wrong_host');
  const bytes = Buffer.isBuffer(res.data) ? res.data : Buffer.from(typeof res.data === 'string' ? res.data : '', 'utf8');
  if (bytes.length > maxBytes) return fail('too_large');
  if (!bytes.length) return fail('not_a_skill');
  if (bytes.includes(0)) return fail('not_text');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return fail('not_text'); }
  text = text.replace(/^﻿/, '');
  return { ok: true, text, url: String(res.url || url), bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

/**
 * A downloaded SKILL.md → what the preview shows and what install would write. Pure (the library is
 * only asked whether the name is taken). `refusals` block the install; the rest is information.
 */
function buildPreview(text, { nameHint = '', url = '', sha256 = '', bytes = 0, lib = null, appVersion = '', platform = (lib && lib.platform) || '', scan = null } = {}) {
  const parts = splitSkill(text);
  if (parts.error === 'missing') return fail('not_a_skill');
  if (parts.error) return fail('bad_front_matter', clip(parts.error, 160));
  const data = parts.data || {};
  const refusals = [];
  const name = slugify(scalar(data.name)) || slugify(nameHint);
  if (!isValidName(name)) refusals.push('no_name');
  const description = scalar(data.description);
  if (!description) refusals.push('no_description');
  else if (description.length > MAX_DESCRIPTION_CHARS) refusals.push('description_long');
  const whenToUse = scalar(data.when_to_use);
  if (whenToUse.length > MAX_WHEN_CHARS) refusals.push('when_long');
  const body = String(parts.body || '').replace(/^(\r?\n)+/, '');
  if (!body.trim()) refusals.push('no_instructions');
  else if (body.length > MAX_BODY_CHARS) refusals.push('instructions_long');
  const perms = parsePermissions(data.permissions);
  if (perms.invalid || perms.unknown.length) refusals.push('unknown_permission');
  const manifest = parseManifest(data, { appVersion, platform });
  // Permission problems are refusals above; the rest (needs a newer Jarvis, other system) is shown.
  const problems = manifest.problems.filter((p) => !/permission/i.test(p));
  const rawVersion = scalar(data.version);
  const version = rawVersion && parseVersion(rawVersion) ? manifest.version : '';
  const requires = cleanRequires(data.requires) || {};
  const dropped = Object.keys(data).filter((key) => !KEPT_KEYS.has(key)).slice(0, 30).map((key) => clip(key, 60));
  let flags = [];
  try {
    const scanText = typeof scan === 'function' ? scan : require('../injection-scan').scanText;
    flags = scanText(`${description}\n${whenToUse}\n${body}`).hits.map((h) => ({ rule: h.rule, sample: clip(h.sample, 80) }));
    // The list text is in the brain's context on every turn: a flag there blocks the install.
    if (scanText(`${description}\n${whenToUse}`).hits.length) refusals.push('listing_flagged');
  } catch { flags = []; }
  let exists = false;
  try { exists = Boolean(lib && isValidName(name) && lib.read(name)); } catch { exists = false; }
  return {
    ok: true,
    preview: {
      name,
      description: clip(description, MAX_DESCRIPTION_CHARS + 1),
      whenToUse: clip(whenToUse, MAX_WHEN_CHARS + 1),
      version,
      permissions: perms.known,
      permissionsDeclared: perms.known.length > 0,
      needsConfirmation: manifest.needsConfirmation,
      requires,
      problems,
      dropped,
      flags,
      refusals,
      exists,
      source: url,
      sha256,
      bytes,
      bodyPreview: body.length > PREVIEW_BODY_CHARS ? `${body.slice(0, PREVIEW_BODY_CHARS)}…` : body,
      bodyChars: body.length,
    },
    // Kept in main only: what install writes.
    record: { description, whenToUse, body, version, permissions: perms.known, requires },
  };
}

/**
 * The installer service: settings, previews waiting for an answer, and the install itself.
 * @param {object} options
 * @param {object} options.lib            the SkillsLibrary
 * @param {string} options.userDataDir    where skills-install.json lives
 * @param {Function} options.fetchImpl    safe-fetch.js `safeFetch` (tests: a fake)
 * @param {() => boolean} [options.localOnly]
 * @param {(info: object) => Promise<boolean>} options.confirm  true only on an explicit yes
 * @param {object} [options.known]        name → GitHub link (default: KNOWN_SKILLS, empty)
 * @param {(area: string, fields: object) => void} [options.record]  security log
 */
function createSkillInstaller({
  lib, userDataDir, fetchImpl, localOnly = () => false, confirm, known = KNOWN_SKILLS,
  now = () => Date.now(), log = console, record = null, appVersion = '', platform = '',
  timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES, ttlMs = PENDING_TTL_MS,
} = {}) {
  if (!lib) throw new TypeError('skills install: lib is required');
  if (!userDataDir) throw new TypeError('skills install: userDataDir is required');
  const file = path.join(userDataDir, SETTINGS_FILE);
  const pending = new Map();

  const warn = (message) => { try { (log.warn || log.log).call(log, `[Skills] ${message}`); } catch { /* ignore */ } };
  const isLocalOnly = () => { try { return Boolean(localOnly()); } catch { return true; } };
  const audit = (fields) => {
    try {
      const fn = typeof record === 'function' ? record : require('../security-log').recordRisk;
      fn('skill_install', fields);
    } catch { /* never blocks */ }
  };

  function readSettings() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { webInstall: raw && raw.webInstall === true };
    } catch {
      return { webInstall: false };
    }
  }

  function writeSettings(next) {
    fs.mkdirSync(userDataDir, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(next), 'utf8');
    fs.renameSync(temp, file);
  }

  const enabled = () => readSettings().webInstall;

  function status() {
    return { ok: true, enabled: enabled(), localOnly: isLocalOnly(), known: Object.keys(known || {}).sort() };
  }

  function setEnabled(on) {
    if (typeof on !== 'boolean') return fail('bad_request');
    try {
      writeSettings({ ...readSettings(), webInstall: on });
    } catch (err) {
      warn(`install switch could not be saved: ${err.message}`);
      return fail('save_failed');
    }
    if (!on) pending.clear();
    return { ok: true, enabled: on };
  }

  function prune() {
    const t = now();
    for (const [token, item] of pending) if (item.expires <= t) pending.delete(token);
    while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value);
  }

  async function preview(source) {
    if (!enabled()) return fail('off');
    if (isLocalOnly()) return fail('local_only');
    const parsed = parseSource(source, known);
    if (!parsed.ok) return parsed;
    const got = await fetchSkillText(parsed.url, { fetchImpl, timeoutMs, maxBytes });
    if (!got.ok) return got;
    const built = buildPreview(got.text, { nameHint: parsed.nameHint, url: got.url, sha256: got.sha256, bytes: got.bytes, lib, appVersion, platform: platform || lib.platform || '' });
    if (!built.ok) return built;
    prune();
    const token = crypto.randomBytes(16).toString('hex');
    pending.set(token, { preview: built.preview, record: built.record, expires: now() + ttlMs });
    prune();
    return { ok: true, token, preview: built.preview };
  }

  /**
   * @param {{ token: string, name?: string }} args  `name`: install under another name (when taken).
   */
  async function install({ token, name } = {}) {
    if (!enabled()) return fail('off');
    prune();
    const item = typeof token === 'string' ? pending.get(token) : null;
    if (!item) return fail('expired');
    const { preview: p, record: r } = item;
    if (p.refusals.length) return fail('refused');
    const target = name === undefined || name === null || name === '' ? p.name : slugify(String(name));
    if (!isValidName(target)) return fail('no_name');
    if (lib.read(target)) return fail('exists');
    let yes = false;
    try {
      yes = (await confirm({
        name: target, description: r.description, whenToUse: r.whenToUse, body: r.body, source: p.source,
        permissions: p.permissions, dropped: p.dropped, flags: p.flags,
      })) === true;
    } catch { yes = false; }
    if (!yes) return fail('cancelled');
    if (!enabled()) return fail('off');
    if (lib.read(target)) return fail('exists');
    const saved = lib.save({
      name: target,
      description: r.description,
      whenToUse: r.whenToUse,
      body: r.body,
      version: r.version || undefined,
      permissions: r.permissions.length ? r.permissions : undefined,
      requires: Object.keys(r.requires || {}).length ? r.requires : undefined,
    });
    if (!saved.ok) return fail('save_failed', saved.error);
    // The marker is what makes the engine treat the skill as outside content: without it, no skill.
    const marked = lib.markOrigin(target, { kind: 'web', url: p.source, sha256: p.sha256, installedAt: now() });
    if (!marked.ok) {
      try { fs.rmSync(path.join(lib.skillsDir(), target), { recursive: true, force: true }); } catch { /* best effort */ }
      return fail('save_failed', marked.error);
    }
    pending.delete(token);
    let host = '';
    try { host = new URL(p.source).hostname; } catch { host = ''; }
    audit({ what: 'install', name: target, host, sha256: String(p.sha256).slice(0, 16), outcome: 'installed' });
    return { ok: true, skill: lib.read(target) };
  }

  return { status, setEnabled, preview, install, enabled, _pending: pending };
}

module.exports = {
  createSkillInstaller, parseSource, fetchSkillText, buildPreview,
  KNOWN_SKILLS, KEPT_KEYS, SETTINGS_FILE, MAX_BYTES, TIMEOUT_MS, PENDING_TTL_MS, RAW_HOST, ORIGIN_FILE,
};
