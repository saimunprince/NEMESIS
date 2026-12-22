const { app, BrowserWindow, dialog, ipcMain, nativeImage, Notification } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
// mime-types pehli zaroorat par load hota hai —
// ye file boot par register hoti hai (dekho electron/main.js ka upar wala note).
const mime = { lookup: (file) => require('mime-types').lookup(file) };

const { createPaths } = require('../shared/paths');
// Least-privilege rules for the channels below (docs/SECURITY_REVIEW_ELECTRON.md E-04/05/07/13/14/15/24).
// The renderer can be steered by a prompt-injected model, so every path / URL / PID it sends is checked here.
const {
  createFsPolicy, filterImportedFolders,
} = require('../../services/fs-policy');
// Argument shape / size checks (docs/IPC_CHANNELS.md): wrong input never reaches a service.
const checks = require('./channel-checks');

const MAX_PICKED_FILES = 5; // pick-and-read-files (the chat box takes 5 attachments)

function buildFsPolicy(app, paths) {
  const userDir = (name) => { try { return app.getPath(name); } catch { return null; } };
  const home = os.homedir();
  return createFsPolicy({
    // The user's own folders (read roots; the policy's name for them is historical).
    writeRoots: ['documents', 'desktop', 'downloads', 'pictures', 'music', 'videos'].map(userDir),
    // Reads may also come from anywhere in the user profile (show_visual's source_file is any
    // file the user names) — minus the deny list below.
    readRoots: [home],
    // Owner decision: Visual Hub may also READ from this PC's own local / removable drives
    // (D:\, E:\ ...). Network and CD drives, system folders, any AppData and secrets stay refused.
    localDrives: true,
    // The app's keys and settings, and every other app's data (browser cookies / passwords).
    denyRoots: [
      userDir('userData'), userDir('appData'), path.join(home, 'AppData'), path.join(home, 'Library'),
      // Linux: other apps' data and the desktop's password stores (appData above is ~/.config).
      ...(process.platform === 'linux'
        ? ['.local/share/keyrings', '.local/share/kwalletd', '.mozilla', '.var', 'snap', '.gnupg', '.pki', '.cache'].map((name) => path.join(home, name))
        : []),
    ],
    // Folders the user imported in Your World (an older build's list, still on disk). Read-only.
    extraReadRoots: () => {
      try {
        return filterImportedFolders(JSON.parse(fs.readFileSync(paths.getFolderConfigPath(), 'utf8')));
      } catch {
        return [];
      }
    },
  });
}

function registerSystemHandlers() {
  const paths = createPaths(app);
  const fsPolicy = buildFsPolicy(app, paths);

  // Visual Hub: jo hissa screen par hai us ki PNG, Downloads mein.
  //
  // Renderer sirf dabbe ki jagah (CSS px) bhejta hai; tasveer main process
  // khud leta hai. Is se renderer ko DOM → image wali koi library nahi
  // chahiye, aur canvas (globe) bhi waise hi aata hai jaisa dikhta hai.
  ipcMain.handle('visual-hub-capture', async (event, payload) => {
    try {
      const rect = checks.captureRect(payload);
      const contents = event.sender;
      // capturePage DIP mein naapta hai; app ka zoom (0.65–1.25) CSS px ko badal deta hai.
      const zoom = contents.getZoomFactor() || 1;
      const area = {
        x: Math.max(0, Math.round(Number(rect?.x) * zoom)),
        y: Math.max(0, Math.round(Number(rect?.y) * zoom)),
        width: Math.round(Number(rect?.width) * zoom),
        height: Math.round(Number(rect?.height) * zoom),
      };
      if (!(area.width > 0 && area.height > 0)) return { success: false, error: 'invalid_area' };
      const image = await contents.capturePage(area);
      if (image.isEmpty()) return { success: false, error: 'empty_capture' };
      const filePath = path.join(app.getPath('downloads'), `jarvis_visual_${Date.now()}.png`);
      fs.writeFileSync(filePath, image.toPNG());
      return { success: true, path: filePath };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // Visual Hub: designer ke page ki POORI tasveer (upar se neeche tak), Downloads mein.
  //
  // Upar wala handler sirf wohi leta hai jo screen par nazar aa raha ho; lamba
  // page us mein adhoora aata tha. Ye page ko ek chhupi hui window mein dobara
  // laga kar poora utaarta hai (services/visual-page-capture.js — hifazat ke
  // taale bhi wahin).
  ipcMain.handle('visual-hub-capture-page', async (_event, payload) => {
    try {
      const { captureVisualPage } = require('../../services/visual-page-capture');
      payload = checks.capturePageArgs(payload);
      const shot = await captureVisualPage({ html: payload?.html, width: payload?.width, height: payload?.height });
      const slug = String(payload?.title || '').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 48).toLowerCase();
      const filePath = path.join(app.getPath('downloads'), `jarvis_visual_${slug ? `${slug}_` : ''}${Date.now()}.png`);
      await fs.promises.writeFile(filePath, shot.png);
      return { success: true, path: filePath, width: shot.width, height: shot.height };
    } catch (error) {
      console.error('[VisualHub] full-page capture failed:', error.message);
      return { success: false, error: error.message };
    }
  });

  // `anyType`: Jarvis Voice (Claude Agent SDK) har file khud kholta hai — tasveer
  // aur PDF Read se, baqi PowerShell se — is liye wahan koi qaid nahi. Classic
  // (Gemini Live) sirf neeche wali qisam samajhta hai.
  //
  // Ek dafa mein zyada se zyada 5 files (dono interfaces ki apni hadd). `data` (base64):
  // tasveer ke liye hamesha (chat box ka preview / stage-files); baqi qisam ke liye sirf
  // jab `anyType` na ho — classic Gemini Live un ka `data` seedha model ko bhejta hai.
  // `anyType` mein baqi files sirf apne raaste se jati hain, is liye parhi nahi jatin.
  //
  // `more` (plan I11, the chat box while the voice setting "attachedFiles" is on): tables, workbooks and
  // slide decks too, and two more sound kinds — the engine reads them (jarvis_voice/attached.py).
  ipcMain.handle('pick-and-read-files', async (event, opts) => {
    const anyType = Boolean(opts && opts.anyType);
    const more = Boolean(opts && opts.more === true);
    const multimodal = { name: 'Multimodal Files', extensions: ['jpg', 'png', 'jpeg', 'webp', 'pdf', 'doc', 'docx', 'txt', 'mp3', 'wav', 'mpeg', ...(more ? ['csv', 'tsv', 'xlsx', 'pptx', 'm4a', 'ogg'] : [])] };
    const options = {
      properties: ['openFile', 'multiSelections'],
      filters: anyType ? [{ name: 'All Files', extensions: ['*'] }] : [multimodal],
    };
    let parent = null;
    try { parent = event && event.sender ? BrowserWindow.fromWebContents(event.sender) : null; } catch { parent = null; }
    const { canceled, filePaths } = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);

    if (canceled || !Array.isArray(filePaths)) return [];

    const results = [];
    for (const filePath of filePaths.slice(0, MAX_PICKED_FILES)) {
      // Ek kharab file (band, hata di gayi) poori pick ko nakaam nahi karti.
      try {
        const stats = await fs.promises.stat(filePath);
        if (!stats.isFile() || stats.size > 50 * 1024 * 1024) continue;

        const mimeType = mime.lookup(filePath) || 'application/octet-stream';
        // With `more` the engine opens every file by its path (a workbook or a recording is never read here).
        const wantData = /^image\//i.test(mimeType) || (!anyType && !more);
        results.push({
          name: path.basename(filePath),
          data: wantData ? (await fs.promises.readFile(filePath)).toString('base64') : '',
          mimeType,
          path: filePath,
        });
      } catch (err) {
        console.warn('[File-Picker] skipped a file that could not be read:', err && err.code ? err.code : 'error');
      }
    }
    return results;
  });

  const clip = require('../../services/clipboard-compat').createClipboard(require('electron'));
  ipcMain.handle('clipboard-read', async () => {
    try {
      // Electron 45: the clipboard is async and has no readHTML / readImage (clipboard-compat.js).
      const image = await clip.readImage();
      return {
        text: await clip.readText(),
        html: await clip.readHTML(),
        image: image.isEmpty() ? null : image.toDataURL(),
      };
    } catch (error) {
      return { error: error.message };
    }
  });

  ipcMain.handle('clipboard-write', async (_event, payload) => {
    try {
      const { text, html, image } = checks.clipboardArgs(payload);
      const png = image ? nativeImage.createFromDataURL(image).toPNG() : null;
      if (html || png) await clip.writeRich({ text, html, png });
      else if (text) await clip.writeText(text);
      return { success: true };
    } catch (error) {
      return { error: error.message };
    }
  });

  // Legacy uncompressed screenshot (Deprecated/Removed)
  // Use 'desktop-screenshot' from desktop-manager instead for AI-optimized capture.

  // 'get-screen-sources' jaan bujh kar hata diya gaya hai. Screen share
  // feature band hai, aur ye handler renderer ko poori screen/window ki
  // list dene ka wahid raasta tha. Computer-use agent ka screenshot
  // desktop-manager.js se aata hai — us par koi asar nahi.

  ipcMain.handle('send-notification', async (_event, payload) => {
    try {
      const { title, body, icon } = checks.notificationArgs(payload);
      // E-15: an icon path is only used when it is a local image the read policy allows
      // (a UNC icon would make Windows connect to that host). The bundle never sends one today.
      let safeIcon;
      if (typeof icon === 'string' && icon) {
        try {
          const checked = fsPolicy.check(icon, 'read');
          if (checked.exists && !checked.isDir && /\.(png|jpe?g|ico|bmp|gif)$/i.test(checked.path)) safeIcon = checked.path;
        } catch { /* ignored: shown without an icon */ }
      }
      const notification = new Notification({
        title: require('../../services/assistant-name').named(title || 'Jarvis'),
        body: body || '',
        icon: safeIcon,
      });
      notification.show();
      return { success: true };
    } catch (error) {
      return { error: error.message };
    }
  });
}

// buildFsPolicy: the same read rules for the document index (doc-index-handlers.js).
module.exports = { registerSystemHandlers, buildFsPolicy };
