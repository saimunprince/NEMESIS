'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// System channels: Visual Hub pictures written to Downloads, the chat box's file chooser, the
// clipboard, and desktop notices. Also builds the read policy for the user's files, which the
// notes and document index channels share.

const fs = require('fs');
const os = require('os');
const path = require('path');
const electron = require('electron');
const { createFsPolicy, filterImportedFolders } = require('../../services/fs-policy');
const checks = require('./channel-checks');

const MAX_PICKED = 5;
const MAX_PICKED_BYTES = 50 * 1024 * 1024;
const BASE_KINDS = ['jpg', 'png', 'jpeg', 'webp', 'pdf', 'doc', 'docx', 'txt', 'mp3', 'wav', 'mpeg'];
const MORE_KINDS = ['csv', 'tsv', 'xlsx', 'pptx', 'm4a', 'ogg'];
const ICON_TYPES = new Set(['.png', '.jpg', '.jpeg', '.ico', '.bmp', '.gif']);
const LINUX_PRIVATE = ['.local/share/keyrings', '.local/share/kwalletd', '.mozilla', '.var', 'snap', '.gnupg', '.pki', '.cache'];

function folderOf(app, name) {
  try { return app.getPath(name); } catch { return null; }
}

function importedFolders(paths) {
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.getFolderConfigPath(), 'utf8'));
    const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.folders) ? parsed.folders : []);
    return filterImportedFolders(list);
  } catch {
    return [];
  }
}

function mountSource() {
  try { return require('../../platform/drives').localMountSource(); } catch { return null; }
}

function onLinux() {
  try { return require('../../platform').current().os === 'linux'; } catch { return false; }
}

function buildFsPolicy(app, paths) {
  const home = os.homedir();
  const userFolders = ['documents', 'desktop', 'downloads', 'pictures', 'music', 'videos'].map((n) => folderOf(app, n));
  const deny = [folderOf(app, 'userData'), folderOf(app, 'appData'), path.join(home, 'AppData'), path.join(home, 'Library')];
  if (onLinux()) for (const rel of LINUX_PRIVATE) deny.push(path.join(home, rel));
  const policy = { localDrives: true, readRoots: [home], writeRoots: userFolders };
  policy.denyRoots = deny;
  policy.extraReadRoots = () => importedFolders(paths);
  policy.localMounts = mountSource();
  return createFsPolicy(policy);
}

function readPolicy() {
  const { createPaths } = require('../shared/paths');
  return buildFsPolicy(electron.app, createPaths(electron.app));
}

function errorMessage(err) {
  return String(err?.message || err || 'error');
}

async function intoDownloads(fileName, png) {
  const target = path.join(electron.app.getPath('downloads'), fileName);
  await fs.promises.writeFile(target, png);
  return target;
}

// A short file-name part from the page's title: letters, digits, '_' and '-', spaces as '-'.
function titleSlug(title) {
  const kept = String(title || '').toLowerCase().replace(/[^\w\s-]/g, '').trim();
  return kept.replace(/\s+/g, '-').slice(0, 48);
}

async function captureArea(event, raw) {
  try {
    const rect = checks.captureRect(raw);
    const zoom = Number(event.sender.getZoomFactor?.()) || 1;
    const area = {
      x: Math.max(0, Math.round(rect.x * zoom)),
      y: Math.max(0, Math.round(rect.y * zoom)),
      width: Math.round(rect.width * zoom),
      height: Math.round(rect.height * zoom),
    };
    if (!(area.width > 0) || !(area.height > 0)) return { success: false, error: 'invalid_area' };
    const shot = await event.sender.capturePage(area);
    if (!shot || shot.isEmpty()) return { success: false, error: 'empty_capture' };
    const saved = await intoDownloads(`jarvis_visual_${Date.now()}.png`, shot.toPNG());
    return { success: true, path: saved };
  } catch (err) {
    return { success: false, error: errorMessage(err) };
  }
}

async function captureWholePage(_event, raw) {
  try {
    const args = checks.capturePageArgs(raw);
    const { captureVisualPage } = require('../../services/visual-page-capture');
    const shot = await captureVisualPage({ html: args.html, width: args.width, height: args.height });
    const slug = titleSlug(args.title);
    const name = slug ? `jarvis_visual_${slug}_${Date.now()}.png` : `jarvis_visual_${Date.now()}.png`;
    const saved = await intoDownloads(name, shot.png);
    return { success: true, path: saved, width: shot.width, height: shot.height };
  } catch (err) {
    console.error(`[VisualHub] full-page capture failed: ${errorMessage(err)}`);
    return { success: false, error: errorMessage(err) };
  }
}

function ownerWindow(event) {
  try {
    const find = electron.BrowserWindow.fromWebContents;
    return typeof find === 'function' ? find(event?.sender) || null : null;
  } catch {
    return null;
  }
}

async function pickFiles(event, raw) {
  const more = Boolean(raw && typeof raw === 'object' && raw.more === true);
  const options = {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Multimodal Files', extensions: more ? [...BASE_KINDS, ...MORE_KINDS] : BASE_KINDS.slice() }],
  };
  const owner = ownerWindow(event);
  const result = owner ? await electron.dialog.showOpenDialog(owner, options) : await electron.dialog.showOpenDialog(options);
  if (!result || result.canceled || !Array.isArray(result.filePaths)) return [];

  const mime = require('mime-types');
  const out = [];
  for (const full of result.filePaths.slice(0, MAX_PICKED)) {
    try {
      const info = await fs.promises.stat(full);
      if (!info.isFile() || info.size > MAX_PICKED_BYTES) continue;
      const name = path.basename(full);
      const mimeType = mime.lookup(name) || 'application/octet-stream';
      const data = mimeType.startsWith('image/') ? (await fs.promises.readFile(full)).toString('base64') : '';
      out.push({ name, data, mimeType, path: full });
    } catch (err) {
      console.warn(`[Files] skipped a picked file (${err?.code || 'error'})`);
    }
  }
  return out;
}

function clipboardHelper() {
  return require('../../services/clipboard-compat').createClipboard(electron);
}

async function readClipboard() {
  try {
    const board = clipboardHelper();
    const reply = { text: await board.readText() };
    reply.html = (await board.readHTML()) || '';
    const pic = await board.readImage();
    reply.image = pic && !pic.isEmpty() ? pic.toDataURL() : null;
    return reply;
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

async function writeClipboard(_event, raw) {
  try {
    const wanted = checks.clipboardArgs(raw);
    const board = clipboardHelper();
    const rich = Boolean(wanted.html || wanted.image);
    if (rich) {
      const png = wanted.image ? electron.nativeImage.createFromDataURL(wanted.image).toPNG() : undefined;
      await board.writeRich({ html: wanted.html, png, text: wanted.text });
    } else if (wanted.text !== undefined) {
      await board.writeText(wanted.text);
    }
    return { success: true };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

// An icon is shown only for a picture file the read policy allows (a UNC path would make
// Windows contact another machine just to draw the notice).
function usableIcon(icon) {
  if (!icon) return undefined;
  try {
    if (!ICON_TYPES.has(path.extname(icon).toLowerCase())) return undefined;
    const seen = readPolicy().check(icon, 'read');
    if (!seen || !seen.exists || seen.isDir) return undefined;
    return seen.path || icon;
  } catch {
    return undefined;
  }
}

async function notify(_event, raw) {
  try {
    const notice = checks.notificationArgs(raw);
    const { named } = require('../../services/assistant-name');
    const shown = { body: notice.body || '' };
    shown.title = named(notice.title || 'Jarvis');
    const icon = usableIcon(notice.icon);
    if (icon) shown.icon = icon;
    new electron.Notification(shown).show();
    return { success: true };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

function registerSystemHandlers() {
  const { ipcMain } = electron;
  ipcMain.handle('visual-hub-capture', captureArea);
  ipcMain.handle('visual-hub-capture-page', captureWholePage);
  ipcMain.handle('pick-and-read-files', pickFiles);
  ipcMain.handle('clipboard-read', readClipboard);
  ipcMain.handle('clipboard-write', writeClipboard);
  ipcMain.handle('send-notification', notify);
}

module.exports = { registerSystemHandlers, buildFsPolicy };
