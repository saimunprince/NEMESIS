const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, Notification, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
// mime-types, systeminformation aur axios pehli zaroorat par load hote hain —
// ye file boot par register hoti hai, aur teeno mil kar window se pehle
// ~0.3–1 s le rahe the (dekho electron/main.js ka upar wala note).
const mime = { lookup: (file) => require('mime-types').lookup(file) };
const si = {
  cpu: () => require('systeminformation').cpu(),
  mem: () => require('systeminformation').mem(),
  graphics: () => require('systeminformation').graphics(),
  osInfo: () => require('systeminformation').osInfo(),
  networkInterfaces: () => require('systeminformation').networkInterfaces(),
  battery: () => require('systeminformation').battery(),
  processes: () => require('systeminformation').processes(),
};
const axios = { get: (...args) => require('axios').get(...args) };

// Heavy, rarely-used libraries load on first use, not at boot: together they
// cost several seconds of main-process time before the window could appear
// (@google/genai ~2 s, mammoth ~2 s, pdf-parse ~1 s on a warm disk).
let _GoogleGenAI = null;
const loadGoogleGenAI = () => (_GoogleGenAI || (_GoogleGenAI = require('@google/genai').GoogleGenAI));
const loadPdfParse = () => require('pdf-parse').PDFParse;
const loadMammoth = () => require('mammoth');

const { createPaths } = require('../shared/paths');
// Provider keys DPAPI se encrypted hain — seedha JSON.parse ab kaam nahi karta.
const keyStore = require('../../services/key-store');
// Least-privilege rules for the channels below (docs/SECURITY_REVIEW_ELECTRON.md E-04/05/07/13/14/15/24).
// The renderer can be steered by a prompt-injected model, so every path / URL / PID it sends is checked here.
const {
  createFsPolicy, filterImportedFolders, checkOpenTarget,
} = require('../../services/fs-policy');
const { searchFilesLiteral } = require('../../services/file-content-search');
// Argument shape / size checks (docs/IPC_CHANNELS.md): wrong input never reaches a service.
const checks = require('./channel-checks');
const { ValidationError } = require('./validate');
const refusedInput = (err) => `invalid input (${err.field}: ${err.code})`;

const MAX_READ_BYTES = 25 * 1024 * 1024; // read-file-content
const MAX_PICKED_FILES = 5; // pick-and-read-files (the chat box takes 5 attachments)

function buildFsPolicy(app, paths) {
  const userDir = (name) => { try { return app.getPath(name); } catch { return null; } };
  const documents = userDir('documents');
  const home = os.homedir();
  return createFsPolicy({
    // Writes / deletes: the user's own folders. Jarvis Data and Jarvis_Vault live in Documents.
    writeRoots: ['documents', 'desktop', 'downloads', 'pictures', 'music', 'videos'].map(userDir),
    // Reads may also come from anywhere in the user profile (show_visual's source_file is any
    // file the user names) — minus the deny list below.
    readRoots: [home],
    // Owner decision: Visual Hub may also READ from this PC's own local / removable drives
    // (D:\, E:\ ...). Network and CD drives, system folders, any AppData and secrets stay refused;
    // open / write / delete are unchanged.
    localDrives: true,
    protectedRoots: documents ? [
      path.join(documents, 'Jarvis Data'),
      path.join(documents, 'Jarvis Data', 'skills'),
      paths.getVaultPath(),
    ] : [],
    // The app's keys and settings, and every other app's data (browser cookies / passwords).
    denyRoots: [
      userDir('userData'), userDir('appData'), path.join(home, 'AppData'), path.join(home, 'Library'),
      // Linux: other apps' data and the desktop's password stores (appData above is ~/.config).
      ...(process.platform === 'linux'
        ? ['.local/share/keyrings', '.local/share/kwalletd', '.mozilla', '.var', 'snap', '.gnupg', '.pki', '.cache'].map((name) => path.join(home, name))
        : []),
    ],
    // Folders the user imported in Your World (opened with system-open). Read-only, never write roots.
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

  ipcMain.handle('get-openrouter-models', async () => {
    try {
      const stored = keyStore.readKey(paths.getOpenRouterKeyPath(), ['apiKey']);
      const apiKey = stored.saved ? stored.value : (app.isPackaged ? null : process.env.OPENROUTER_API_KEY);

      if (!apiKey) return { error: 'OpenRouter Key missing' };

      const response = await axios.get('https://openrouter.ai/api/v1/models', {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://jarvis.ai',
          'X-Title': 'Jarvis',
        },
      });

      return response.data;
    } catch (error) {
      console.error('[Electron] Error fetching models:', error.message);
      return { error: error.message };
    }
  });

  // E-05 / E-15: https links, or an existing file / folder in the allowed read roots (the
  // caller today is "open folder" for an imported folder in Your World). Programs, scripts,
  // shortcuts, UNC paths, file: and every custom protocol (ms-msdt:, search-ms: ...) are refused.
  ipcMain.handle('system-open', async (_event, payload) => {
    let decision;
    try {
      decision = checkOpenTarget(payload?.target, fsPolicy);
    } catch (error) {
      console.warn('[system-open] refused:', error.code || error.message);
      return { success: false, error: error.message, code: error.code };
    }
    if (decision.kind === 'url') {
      await shell.openExternal(decision.value);
      return true;
    }
    const failure = await shell.openPath(decision.value);
    return failure ? { success: false, error: failure } : true;
  });

  ipcMain.handle('web-search', async (_event, payload) => {
    try {
      const { query } = checks.webSearchArgs(payload);
      const stored = keyStore.readKey(paths.getSecretKeyPath(), ['geminiKey', 'apiKey']);
      const apiKey = stored.saved ? stored.value : (app.isPackaged ? null : process.env.GEMINI_API_KEY);

      if (!apiKey) {
        return { error: 'Gemini API Key not configured. Please add it in Settings.' };
      }

      const GoogleGenAI = loadGoogleGenAI();
      const ai = new GoogleGenAI({ apiKey });
      const result = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [{
          role: 'user',
          parts: [{ text: `Search the internet and provide comprehensive, detailed results for: "${query}". Include specific facts, data, URLs/sources where possible. Format the response clearly.` }],
        }],
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

      let text = '';
      try {
        if (typeof result.text === 'string') {
          text = result.text;
        } else if (result.candidates?.[0]?.content?.parts?.[0]?.text) {
          text = result.candidates[0].content.parts[0].text;
        } else if (result.response && typeof result.response.text === 'function') {
          text = result.response.text();
        } else {
          console.warn('[Web Search] Unexpected response structure:', JSON.stringify(result).slice(0, 500));
          text = JSON.stringify(result);
        }
      } catch (textErr) {
        console.error('[Web Search] Text extraction error:', textErr.message);
        text = 'Search completed but could not parse result.';
      }

      const sources = [];
      try {
        const metadata = result.candidates?.[0]?.groundingMetadata;
        if (metadata?.groundingChunks) {
          for (const chunk of metadata.groundingChunks) {
            if (chunk.web) {
              sources.push({ title: chunk.web.title || '', url: chunk.web.uri || '' });
            }
          }
        }
      } catch (_error) {
        return { success: true, content: text, sources: sources.slice(0, 10) };
      }

      return { success: true, content: text, sources: sources.slice(0, 10) };
    } catch (error) {
      if (error instanceof ValidationError) return { error: refusedInput(error) };
      console.error('[Web Search] Error:', error.message);
      return { error: `Web search failed: ${error.message}` };
    }
  });

  // E-14: literal (escaped) text search, never new RegExp(input); only inside the read roots;
  // caps on query length, depth, files, results and time; secret files and links skipped.
  ipcMain.handle('search-files-content', async (_event, payload) => {
    try {
      const { query, searchPath, fileTypes } = payload || {};
      const requested = searchPath || path.join(app.getPath('documents'), 'Jarvis Data');
      let base;
      try {
        base = fsPolicy.check(requested, 'read');
      } catch (error) {
        return { success: false, error: error.message };
      }
      if (!base.exists || !base.isDir) return { success: false, error: `Path does not exist: ${requested}` };
      return searchFilesLiteral({ query, basePath: base.path, fileTypes, isReadable: fsPolicy.readFilter() });
    } catch (error) {
      return { error: `File search failed: ${error.message}` };
    }
  });

  // Only a real PNG / JPEG / GIF / WebP (checked by its first bytes, 30 MB cap) is written, with
  // the matching extension.
  ipcMain.handle('save-image', async (_event, payload) => {
    let image;
    try {
      image = checks.imageArgs(payload);
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      return { success: false, error: refusedInput(error) };
    }
    const filePath = path.join(app.getPath('downloads'), `jarvis_ai_${Date.now()}.${image.ext}`);
    fs.writeFileSync(filePath, image.buffer);
    return filePath;
  });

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

  // E-13 / E-15: the caller is show_visual's `source_file` (any file the user names). The read
  // policy applies (no UNC, no app keys / AppData / secrets) and a 25 MB cap before
  // anything is loaded into memory or handed to the PDF/DOCX/XLSX parsers.
  ipcMain.handle('read-file-content', async (_event, payload) => {
    try {
      const requested = payload?.path;
      let checked;
      try {
        checked = fsPolicy.check(requested, 'read');
      } catch (error) {
        console.warn(`[File-Reader] Refused (${error.code || 'error'})`);
        return { error: error.message };
      }
      const filePath = checked.path;
      console.log(`[File-Reader] Reading file: ${filePath}`);
      if (!checked.exists) {
        console.error(`[File-Reader] File not found: ${filePath}`);
        return { error: 'File not found' };
      }
      if (checked.isDir) return { error: 'That is a folder, not a file.' };
      const size = fs.statSync(filePath).size;
      if (size > MAX_READ_BYTES) return { error: `The file is too large (${Math.round(size / 1048576)} MB; the limit is 25 MB).` };

      const mimeType = mime.lookup(filePath) || '';
      const ext = path.extname(filePath).toLowerCase();
      const buffer = fs.readFileSync(filePath);
      console.log(`[File-Reader] Detected Mime: ${mimeType}, Ext: ${ext}, Size: ${buffer.length} bytes`);

      if (mimeType === 'application/pdf' || ext === '.pdf') {
        console.log('[File-Reader] Parsing PDF...');
        // pdf-parse v2 is a class: `new PDFParse({ data }).getText()`. Calling
        // it as a function (the v1 API) threw "Class constructors cannot be
        // invoked without 'new'", so PDF reading always failed.
        const PDFParse = loadPdfParse();
        const parser = new PDFParse({ data: buffer });
        let data;
        try {
          data = await parser.getText();
        } finally {
          try { await parser.destroy(); } catch { /* already released */ }
        }
        console.log(`[File-Reader] PDF Parsed. Content length: ${data.text?.length || 0}`);
        return { content: data.text };
      }
      if (
        mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        || ext === '.docx'
      ) {
        console.log('[File-Reader] Parsing Docx...');
        const result = await loadMammoth().extractRawText({ buffer });
        console.log(`[File-Reader] Docx Parsed. Content length: ${result.value?.length || 0}`);
        return { content: result.value };
      }
      if (ext === '.xlsx') {
        // Excel → CSV jaisa matn (Visual Hub "is sheet ka chart banao" ke liye).
        // exceljs bhaari hai, is liye sirf zaroorat par load hoti hai. Pehli
        // teen sheets, har ek ki pehli 400 qatarein — model ke liye kaafi.
        console.log('[File-Reader] Parsing Xlsx...');
        const ExcelJS = require('exceljs');
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(buffer);
        const cellText = (cell) => {
          const v = cell.value;
          if (v === null || v === undefined) return '';
          if (v instanceof Date) return v.toISOString().slice(0, 10);
          // Formula: natija; rich text / hyperlink: sirf matn.
          const text = typeof v === 'object' ? (v.result ?? v.text ?? (Array.isArray(v.richText) ? v.richText.map((r) => r.text).join('') : cell.text)) : v;
          const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
          return /[",]/.test(flat) ? `"${flat.replace(/"/g, '""')}"` : flat;
        };
        const sheets = [];
        for (const sheet of workbook.worksheets.slice(0, 3)) {
          const lines = [];
          sheet.eachRow({ includeEmpty: false }, (row) => {
            if (lines.length >= 400) return;
            const cells = [];
            row.eachCell({ includeEmpty: true }, (cell) => cells.push(cellText(cell)));
            lines.push(cells.join(','));
          });
          if (lines.length) sheets.push(`# Sheet: ${sheet.name} (${sheet.rowCount} rows)\n${lines.join('\n')}`);
        }
        return { content: sheets.join('\n\n') };
      }
      if (
        mimeType.startsWith('text/')
        || mimeType === 'application/json'
        || mimeType === 'application/javascript'
        || ['.txt', '.md', '.json', '.js', '.ts', '.tsx', '.css'].includes(ext)
      ) {
        console.log('[File-Reader] Reading as Text...');
        return { content: buffer.toString('utf8') };
      }

      console.warn(`[File-Reader] Unsupported file type: ${mimeType}`);
      return { content: `[Binary/Image File: ${path.basename(filePath)}]. The content of this file is visual or binary.` };
    } catch (error) {
      console.error('[File-Reader] CRITICAL ERROR:', error);
      return { error: error.message };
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
  ipcMain.handle('pick-and-read-files', async (event, opts) => {
    const anyType = Boolean(opts && opts.anyType);
    const multimodal = { name: 'Multimodal Files', extensions: ['jpg', 'png', 'jpeg', 'webp', 'pdf', 'doc', 'docx', 'txt', 'mp3', 'wav', 'mpeg'] };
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
        const wantData = /^image\//i.test(mimeType) || !anyType;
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
        title: title || 'Jarvis',
        body: body || '',
        icon: safeIcon,
      });
      notification.show();
      return { success: true };
    } catch (error) {
      return { error: error.message };
    }
  });

  ipcMain.handle('get-detailed-system-info', async () => {
    try {
      const [cpu, mem, graphics, osInfo, network, battery] = await Promise.all([
        si.cpu(),
        si.mem(),
        si.graphics(),
        si.osInfo(),
        si.networkInterfaces(),
        si.battery(),
      ]);
      return { cpu, mem, graphics, os: osInfo, network, battery };
    } catch (error) {
      return { error: error.message };
    }
  });

  ipcMain.handle('window-control', async (_event, payload) => {
    try {
      const action = checks.windowAction(payload);
      const win = BrowserWindow.getFocusedWindow();
      if (!win) return { error: 'No focused window' };

      switch (action) {
        case 'minimize':
          win.minimize();
          break;
        case 'maximize':
          if (win.isMaximized()) win.unmaximize();
          else win.maximize();
          break;
        case 'close':
          win.close();
          break;
        case 'fullscreen':
          win.setFullScreen(!win.isFullScreen());
          break;
        default:
          break;
      }
      return { success: true };
    } catch (error) {
      return { error: error.message };
    }
  });

  ipcMain.handle('get-processes', async () => {
    try {
      const processes = await si.processes();
      return processes.list
        .sort((a, b) => b.cpu - a.cpu)
        .slice(0, 20)
        .map((proc) => ({ name: proc.name, pid: proc.pid, cpu: proc.cpu, mem: proc.mem }));
    } catch (error) {
      return { error: error.message };
    }
  });
}

// buildFsPolicy: the same read rules for the document index (doc-index-handlers.js).
module.exports = { registerSystemHandlers, buildFsPolicy };
