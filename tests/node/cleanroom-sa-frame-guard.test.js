'use strict';
// Clean-room black-box tests for electron/services/frame-guard.js (docs/cleanroom/services-a.md, section 3).
const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldBlockFrameNavigation, isHubPageFrame, isAppTopFrame } = require('../../electron/services/frame-guard');

const top = { origin: 'http://localhost:5173', parent: null };
const hub = { origin: 'null', parent: top };
const insideHub = { origin: 'null', parent: hub };
const player = { origin: 'https://www.youtube-nocookie.com', parent: top };
const nullInPlayer = { origin: 'null', parent: player };
const opaqueTop = { origin: 'null', parent: null };

test('isHubPageFrame: an opaque-origin frame right under the app window, or nested in such frames', () => {
  assert.equal(isHubPageFrame(hub), true);
  assert.equal(isHubPageFrame(insideHub), true);
  assert.equal(isHubPageFrame(player), false);
  assert.equal(isHubPageFrame(nullInPlayer), false, 'an opaque frame inside a real-origin child is not the hub');
  assert.equal(isHubPageFrame(opaqueTop), false, 'a top frame is never the hub page');
  assert.equal(isHubPageFrame(null), false);
  assert.equal(isHubPageFrame(undefined), false);
});

test('isAppTopFrame: a frame with no parent and a real origin', () => {
  assert.equal(isAppTopFrame(top), true);
  assert.equal(isAppTopFrame(opaqueTop), false);
  assert.equal(isAppTopFrame(hub), false);
  assert.equal(isAppTopFrame(null), false);
});

test('frames whose properties throw (destroyed) are treated as "no"', () => {
  const dead = { get origin() { throw new Error('gone'); }, get parent() { throw new Error('gone'); } };
  assert.equal(isHubPageFrame(dead), false);
  assert.equal(isAppTopFrame(dead), false);
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: 'https://x', frame: dead, initiator: dead }), false);
});

test('shouldBlockFrameNavigation: blocks the hub page or a frame it starts', () => {
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: 'https://evil.example/?d=1', frame: hub, initiator: hub }), true);
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: 'https://evil.example/', frame: insideHub, initiator: insideHub }), true);
  // A frame of the app navigated by the hub page.
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: 'https://evil.example/', frame: player, initiator: hub }), true);
  // Initiator unknown, frame is the hub page.
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: 'https://evil.example/', frame: hub }), true);
});

test('shouldBlockFrameNavigation: lets through the main frame, about: URLs, and navigations the app window starts', () => {
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: true, url: 'https://x/', frame: hub, initiator: hub }), false);
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: 'about:srcdoc', frame: hub, initiator: hub }), false);
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: 'about:blank', frame: hub, initiator: hub }), false);
  // The app's own new iframe still shows an opaque origin before its first navigation (YouTube player).
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: 'https://www.youtube-nocookie.com/embed/x', frame: hub, initiator: top }), false);
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: 'https://www.youtube.com/', frame: player, initiator: player }), false);
  assert.equal(shouldBlockFrameNavigation(null), false);
  assert.equal(shouldBlockFrameNavigation(undefined), false);
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false }), false);
});
