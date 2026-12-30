'use strict';
/**
 * Which turn a question belongs to, and which turns the user stopped (R3-AI-8, round 4).
 *
 * An ordinary Stop used to leave the app's own questions (askUser: an email to send, a Chrome click, a
 * pin write) open on the banner, where an Approve was still a yes, and a call of the stopped turn that
 * reached the app after the stop still ran. Two things are kept here so that the stop can be exact:
 *
 *   - the turn an engine call belongs to. The engine marks its bridge events with `turn` (host.py
 *     `turn_scope`); the handler runs inside `inTurn(turn, ...)`, and a question asked anywhere under it
 *     reads `currentOwner()`. A question asked outside any engine call came from a page (`PAGE`).
 *   - the turns that were stopped: the engine's `{"event":"turn","state":"stopped","id"}`, and the
 *     page's own stop for the tools the page runs (`stopPage` until `pageSettled`, at most
 *     PAGE_STOP_MAX_MS: a page that goes away must not keep later questions from being asked).
 *
 * Nothing here answers yes or runs anything: `isStopped` / `pageStopped` only ever turn a question into a
 * no or keep a call from starting.
 */
const { AsyncLocalStorage } = require('node:async_hooks');

const TURN = /^[A-Za-z0-9_.-]{1,40}$/;   // the engine's turn id (logcid.py: word characters, dot, dash; 40 at most)
const PAGE = 'page';
const ENGINE = 'engine';
const MAX_STOPPED = 64;
const PAGE_STOP_MAX_MS = 20 * 1000;
const STOPPED_TEXT = 'Stopped by the user before this ran. Nothing was done.';

const scope = new AsyncLocalStorage();

/** A usable turn id, or ''. */
function turnOf(value) {
  return typeof value === 'string' && TURN.test(value) ? value : '';
}

/**
 * Run `fn` as part of `turn` (no usable turn: as part of none). Everything it awaits keeps the turn.
 * `stops`: the list `currentStopped()` reads, so a job waiting in a service's own queue can see that
 * its turn was stopped when its place comes.
 */
function inTurn(turn, fn, stops = null) {
  return scope.run({ turn: turnOf(turn), stops }, fn);
}

/** The turn of the engine call being answered here; '' outside one. */
function currentTurn() {
  const store = scope.getStore();
  return store && store.turn ? store.turn : '';
}

/**
 * Who a question asked right now belongs to: the turn of the engine call it is asked under, ENGINE
 * for an engine call that names no turn (nobody's stop answers those), or PAGE outside any engine call.
 */
function currentOwner() {
  const store = scope.getStore();
  if (!store) return PAGE;
  return store.turn || ENGINE;
}

/**
 * Was the turn of the engine call being answered here stopped by the user? False outside an engine
 * call. A service asks this just before it starts a job that waited in its queue.
 */
function currentStopped(stops = null) {
  const store = scope.getStore();
  const list = stops || (store && store.stops);
  if (!store || !store.turn || !list) return false;
  try { return list.isStopped(store.turn) === true; } catch { return false; }
}

function createTurnStops({ now = () => Date.now() } = {}) {
  const stopped = new Set();   // insertion order = age
  let pageUntil = 0;
  return {
    /** The user stopped this turn. False for a value that is no turn id. */
    stop(turn) {
      const id = turnOf(turn);
      if (!id) return false;
      stopped.delete(id);
      stopped.add(id);
      while (stopped.size > MAX_STOPPED) stopped.delete(stopped.values().next().value);
      return true;
    },
    isStopped(turn) {
      const id = turnOf(turn);
      return Boolean(id) && stopped.has(id);
    },
    stopPage() { pageUntil = now() + PAGE_STOP_MAX_MS; },
    pageSettled() { pageUntil = 0; },
    pageStopped() { return pageUntil > now(); },
    /** Is the asker (a turn id, or PAGE) one the user stopped? */
    ownerStopped(owner) {
      return owner === PAGE ? pageUntil > now() : this.isStopped(owner);
    },
  };
}

module.exports = { PAGE, ENGINE, currentOwner, MAX_STOPPED, PAGE_STOP_MAX_MS, STOPPED_TEXT, turnOf, inTurn, currentTurn, currentStopped, createTurnStops };
