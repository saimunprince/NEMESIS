'use strict';

// Clean-room acceptance tests for electron/services/memory/config.js (docs/cleanroom/memory.md, D5).
// The constants are a data contract: enum strings and flag bits are stored in user databases,
// and other modules, the renderer and tests rely on the numbers.

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../../electron/services/memory/config');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

test('exports exactly the documented names', () => {
  assert.deepEqual(Object.keys(C).sort(), [
    'AGENT', 'AUTOMATED_PREFIXES', 'BACKUP', 'BRAIN_CARD', 'BUDGETS', 'CHANNELS', 'CORRECTIONS', 'DAY', 'DIGEST', 'EVENTS',
    'FILES', 'HOUR', 'INFERRED_MAX_CONFIDENCE', 'INTENTIONS', 'JOBS', 'LIMITS', 'MEMORY_SOURCES', 'MEMORY_STATUSES',
    'MEMORY_TYPES', 'MIN', 'MINDS', 'ORIGINS', 'REVIEW', 'SEARCH', 'SINGLE_VALUED_TYPES', 'SPEAKERS', 'TURN_FLAGS',
  ]);
  assert.deepEqual([C.MIN, C.HOUR, C.DAY], [MIN, HOUR, DAY]);
});

test('stored enums and flag bits (values persisted in user databases)', () => {
  assert.deepEqual(C.MEMORY_TYPES, ['identity', 'preference', 'relationship', 'project', 'routine', 'event', 'opinion', 'instruction', 'other']);
  assert.deepEqual([...C.SINGLE_VALUED_TYPES].sort(), ['identity', 'instruction', 'opinion', 'preference', 'routine']);
  assert.ok(C.SINGLE_VALUED_TYPES instanceof Set);
  assert.deepEqual(C.MEMORY_STATUSES, ['candidate', 'active', 'superseded', 'retracted']);
  assert.deepEqual(C.ORIGINS, ['stated', 'inferred', 'assistant_tool', 'manual', 'imported', 'agent_action']);
  assert.deepEqual(C.MEMORY_SOURCES, ['user_said', 'inferred', 'imported', 'tool', 'legacy']);
  assert.equal(C.INFERRED_MAX_CONFIDENCE, 0.9);
  assert.deepEqual(C.CHANNELS, ['voice', 'hermes', 'awareness', 'remote']);
  assert.deepEqual(C.SPEAKERS, ['user', 'assistant', 'awareness']);
  assert.deepEqual(C.MINDS, ['voice', 'hermes', 'awareness']);
  assert.deepEqual(C.TURN_FLAGS, { recalled: 1, external: 2, redacted: 4, automated: 8, truncated: 16, forgotten: 32 });
  assert.deepEqual(C.AUTOMATED_PREFIXES, ['[Automated record', '[Memory note via Jarvis', '[Memory request via Jarvis', '[MEMORY NOTE]', '[SYSTEM_MEMORY_INJECTION]']);
});

test('files and limits', () => {
  assert.deepEqual(C.FILES, { dirName: 'memory', dbName: 'memory.db', backupDirName: 'backups' });
  assert.deepEqual(C.LIMITS, {
    turnMaxChars: 8000, memoryMaxChars: 2000, rememberPerSession: 30, followUpsPerSession: 8,
    digestMemoriesPerSession: 8, digestIntentionsPerSession: 5, pinnedMax: 20, pinnedMaxChars: 1400, triggerWordsPerMemory: 8,
  });
});

test('context budgets, brain card and corrections', () => {
  assert.deepEqual(C.BUDGETS, {
    voice: { profile: 700, intentions: 300, lastTime: 400 },
    hermes: { profile: 2000, intentions: 800, lastTime: 900 },
    awareness: { profile: 400, intentions: 300, lastTime: 200 },
    recallChars: { voice: 900, hermes: 2400, awareness: 500 },
  });
  assert.deepEqual(C.BRAIN_CARD, { maxChars: 2400, updateMaxChars: 1200 });
  assert.deepEqual(C.CORRECTIONS, { unconfirmedConfidence: 0.9, evidenceWindowMs: 10 * MIN, evidenceShare: 0.6, relatedCoverage: 0.6, quoteChars: 160 });
});

test('search tuning', () => {
  assert.deepEqual(C.SEARCH, {
    perChannel: 30, rrfK: 60,
    weights: { memUni: 1.0, memTri: 0.8, memSkel: 0.45, memEntity: 1.1, memTrigger: 2.0, turnUni: 0.8, turnTri: 0.6, turnSkel: 0.35, episodeUni: 0.7, episodeSkel: 0.3 },
    activationWeight: 0.25, salienceWeight: 0.25, activationDecay: 0.5,
    salience: { explicit: 0.30, future: 0.25, emotion: 0.20, surprise: 0.15, useful: 0.10 },
    foundCoverage: 0.6, weakCoverage: 0.34, absentWeight: 0.3, rareShare: 0.02, idfMinDocs: 40,
    userTurnBoost: 1.15, coverageFloor: 0.6, proactiveCoverage: 0.75, defaultK: 6, turnWindow: 1,
  });
});

test('recall agent, digest and review', () => {
  assert.deepEqual(C.AGENT, {
    recentMessages: 15, recentMessageMaxChars: 600, questionMaxChars: 1200, keywordsMaxChars: 200,
    factsMaxChars: 120000, episodesMaxChars: 24000, turnsMaxChars: 40000, turnMaxChars: 500, followUpsMax: 40,
    olderHits: 6, answerMaxChars: 1100, maxOutputTokens: 500, timeoutMs: 8000, asksPerSession: 40, pendingTtlMs: 5 * MIN,
  });
  assert.deepEqual(C.DIGEST, {
    quietMs: 15 * MIN, minUserTurns: 2, maxCharsPerCall: 14000, maxAttempts: 3, promptVersion: 'd3',
    promoteAfterSessions: 2, candidateStaleDays: 90, monthlyCapUsd: 1.0, dailyCallCap: 60, fallbackCostUsd: 0.002,
    pricesPerMTok: { anthropic: { input: 0.10, output: 0.50 }, default: { input: 0.50, output: 3.00 } },
  });
  assert.deepEqual(C.REVIEW, {
    minToolCalls: 3, bindWindowMs: 10 * MIN, maxPendingRuns: 5, leadMs: 5 * MIN, maxTurns: 40, maxCharsPerCall: 12000,
    maxOutputTokens: 700, maxDrafts: 5, maxAttempts: 2, promptVersion: 'r1',
  });
});

test('intentions, events, jobs and backups', () => {
  assert.deepEqual(C.INTENTIONS, { expiryAfterDueMs: 14 * DAY, expiryUndatedMs: 30 * DAY, sameOverlap: 0.6, sameOverlapWithCue: 0.34 });
  assert.deepEqual(C.EVENTS, { askAfterMs: 45 * MIN, dropAfterMs: 7 * DAY, pastLimitMs: 2 * HOUR, confidenceFloor: 0.6, perSession: 5, maxOpen: 30 });
  assert.deepEqual(C.JOBS, { leaseMs: 5 * MIN, retryBaseMs: 2 * MIN, tickMs: 60 * 1000 });
  assert.deepEqual(C.BACKUP, { firstCheckMs: 10 * MIN, minIntervalMs: 20 * HOUR, keepDaily: 7, keepWeekly: 4, keepMonthly: 12 });
});
