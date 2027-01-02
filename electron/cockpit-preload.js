'use strict';
// The cockpit window's bridge (services/cockpit-ui.js). Its channels live on that one window (webContents.ipc), so no other page can
// call them and this page can call nothing of the main window's. `pc` and `allow` are answered
// only for what the owner allowed and, for an act, only right after the owner's own press (services/cockpit-ui.js).
const { contextBridge, ipcRenderer, webUtils } = require('electron');

let link = null; let platform = ''; let seats = false;
try { ({ link, platform, seats } = ipcRenderer.sendSync('cockpit:link')); } catch { /* the page then says that nobody answers */ }

contextBridge.exposeInMainWorld('cockpit', {
  platform,
  ...(link ? { link } : {}),
  readings: () => ipcRenderer.invoke('cockpit:readings'),
  live: (topic) => ipcRenderer.invoke('cockpit:live', String(topic)),
  vitals: () => ipcRenderer.invoke('cockpit:vitals'),
  openLink: (url, text) => ipcRenderer.send('cockpit:open-link', String(url), typeof text === 'string' ? text.slice(0, 2000) : ''),
  filePath: (f) => webUtils.getPathForFile(f),
  setClickThrough: (on) => ipcRenderer.send('cockpit:through', !!on),
  ...(platform === 'linux' ? { touch: (boxes) => ipcRenderer.send('cockpit:touch', boxes) } : {}),
  focus: (on) => ipcRenderer.send('cockpit:focus', !!on),
  front: (on) => ipcRenderer.send('cockpit:front', !!on),
  ...(seats ? { onSeat: (fn) => { ipcRenderer.on('cockpit:seat', (_e, at) => fn(at)); } } : {}),
  aside: () => {},
  onHotkey: (fn) => { ipcRenderer.on('cockpit:hotkey', (_e, what) => fn(what)); },
  pc: (right, what, arg) => ipcRenderer.invoke('cockpit:pc', String(right), String(what), arg),
  allow: (right, on) => ipcRenderer.invoke('cockpit:allow', String(right), !!on),
  onTold: (fn) => { ipcRenderer.on('cockpit:told', (_e, n) => fn(n)); },
  workArea: () => ipcRenderer.invoke('cockpit:work-area'),
  reducedMotion: () => ipcRenderer.invoke('cockpit:reduced-motion'),
  typeKey: () => ipcRenderer.invoke('cockpit:type-key'),
  backdrop: (rects) => ipcRenderer.invoke('cockpit:backdrop', rects),
  nextScreen: () => ipcRenderer.invoke('cockpit:next-screen'),
  followScreen: (on) => ipcRenderer.invoke('cockpit:follow', on),
  onScreen: (fn) => { ipcRenderer.on('cockpit:screen', (_e, s) => fn(s)); },
  busy: (on) => ipcRenderer.send('cockpit:busy', !!on),
  quit: () => ipcRenderer.send('cockpit:close'),
  show: () => {},
  hide: () => ipcRenderer.send('cockpit:close'),
  tray: () => {},
});
