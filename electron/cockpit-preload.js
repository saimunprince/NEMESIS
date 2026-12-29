'use strict';
// The cockpit window's bridge (services/cockpit-ui.js). Its channels live on that one window (webContents.ipc), so no other page can
// call them and this page can call nothing of the main window's. It reads the PC and moves its own window; nothing here acts on the PC.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

let link = null; let platform = '';
try { ({ link, platform } = ipcRenderer.sendSync('cockpit:link')); } catch { /* the page then says that nobody answers */ }

contextBridge.exposeInMainWorld('cockpit', {
  platform,
  ...(link ? { link } : {}),
  readings: () => ipcRenderer.invoke('cockpit:readings'),
  live: (topic) => ipcRenderer.invoke('cockpit:live', String(topic)),
  vitals: () => ipcRenderer.invoke('cockpit:vitals'),
  openLink: (url) => ipcRenderer.send('cockpit:open-link', String(url)),
  filePath: (f) => webUtils.getPathForFile(f),
  setClickThrough: (on) => ipcRenderer.send('cockpit:through', !!on),
  ...(platform === 'linux' ? { touch: (boxes) => ipcRenderer.send('cockpit:touch', boxes) } : {}),
  focus: (on) => ipcRenderer.send('cockpit:focus', !!on),
  aside: () => {},
  onHotkey: (fn) => { ipcRenderer.on('cockpit:hotkey', (_e, what) => fn(what)); },
  onTold: () => {},
  workArea: () => ipcRenderer.invoke('cockpit:work-area'),
  reducedMotion: () => ipcRenderer.invoke('cockpit:reduced-motion'),
  typeKey: () => ipcRenderer.invoke('cockpit:type-key'),
  backdrop: (rects) => ipcRenderer.invoke('cockpit:backdrop', rects),
  nextScreen: () => ipcRenderer.invoke('cockpit:next-screen'),
  quit: () => ipcRenderer.send('cockpit:close'),
  show: () => {},
  hide: () => ipcRenderer.send('cockpit:close'),
  tray: () => {},
});
