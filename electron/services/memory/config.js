'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// Every tuning number and word list of the memory core, kept in one file. There is no logic
// here. Enum strings and flag bits end up in user databases, so their meaning is fixed.
// (Key order inside the objects carries no meaning; only the arrays are ordered.)

const MIN = 60000;
const HOUR = MIN * 60;
const DAY = HOUR * 24;

// Where the database lives under userData.
const FILES = { backupDirName: 'backups', dbName: 'memory.db', dirName: 'memory' };

// Hard caps. A memory over its cap is refused, never shortened.
const LIMITS = {
  memoryMaxChars: 2000,
  turnMaxChars: 8000,
  pinnedMaxChars: 1400,
  pinnedMax: 20,
  triggerWordsPerMemory: 8,
  // per conversation session
  rememberPerSession: 30,
  followUpsPerSession: 8,
  digestIntentionsPerSession: 5,
  digestMemoriesPerSession: 8,
};

// Character budgets of the state card (profile / promises / last talk) and of recall text.
const BUDGETS = {
  recallChars: { awareness: 500, hermes: 2400, voice: 900 },
  awareness: { lastTime: 200, intentions: 300, profile: 400 },
  hermes: { lastTime: 900, intentions: 800, profile: 2000 },
  voice: { lastTime: 400, intentions: 300, profile: 700 },
};

const BRAIN_CARD = { updateMaxChars: 1200, maxChars: 2400 };

const CORRECTIONS = {
  quoteChars: 160,
  evidenceShare: 0.6,
  evidenceWindowMs: MIN * 10,
  relatedCoverage: 0.6,
  unconfirmedConfidence: 0.9,
};

const SEARCH = {
  defaultK: 6,
  perChannel: 30,
  turnWindow: 1,
  rrfK: 60,
  // channel weights in the rank fusion
  weights: {
    memTrigger: 2, memEntity: 1.1, memUni: 1, memTri: 0.8, memSkel: 0.45,
    turnTri: 0.6, turnUni: 0.8, turnSkel: 0.35,
    episodeSkel: 0.3, episodeUni: 0.7,
  },
  // coverage thresholds
  weakCoverage: 0.34,
  foundCoverage: 0.6,
  coverageFloor: 0.6,
  proactiveCoverage: 0.75,
  // word weighting
  idfMinDocs: 40,
  rareShare: 0.02,
  absentWeight: 0.3,
  userTurnBoost: 1.15,
  // memory strength in the score
  activationDecay: 0.5,
  activationWeight: 0.25,
  salienceWeight: 0.25,
  salience: { useful: 0.1, surprise: 0.15, emotion: 0.2, future: 0.25, explicit: 0.3 },
};

// The recall agent's prompt sizes.
const AGENT = {
  timeoutMs: 8000,
  pendingTtlMs: MIN * 5,
  asksPerSession: 40,
  maxOutputTokens: 500,
  answerMaxChars: 1100,
  questionMaxChars: 1200,
  keywordsMaxChars: 200,
  factsMaxChars: 120000,
  episodesMaxChars: 24000,
  turnsMaxChars: 40000,
  turnMaxChars: 500,
  recentMessageMaxChars: 600,
  recentMessages: 15,
  followUpsMax: 40,
  olderHits: 6,
};

// promptVersion is part of job keys and of stored rows: change it only on purpose.
const DIGEST = {
  promptVersion: 'd3',
  maxAttempts: 3,
  quietMs: MIN * 15,
  minUserTurns: 2,
  maxCharsPerCall: 14000,
  candidateStaleDays: 90,
  promoteAfterSessions: 2,
  // spending guards
  dailyCallCap: 60,
  monthlyCapUsd: 1,
  fallbackCostUsd: 0.002,
  pricesPerMTok: {
    default: { output: 3, input: 0.5 },
    anthropic: { output: 0.5, input: 0.1 },
  },
};

const REVIEW = {
  promptVersion: 'r1',
  maxAttempts: 2,
  maxDrafts: 5,
  maxPendingRuns: 5,
  minToolCalls: 3,
  leadMs: MIN * 5,
  bindWindowMs: MIN * 10,
  maxTurns: 40,
  maxOutputTokens: 700,
  maxCharsPerCall: 12000,
};

const INTENTIONS = {
  sameOverlapWithCue: 0.34,
  sameOverlap: 0.6,
  expiryUndatedMs: DAY * 30,
  expiryAfterDueMs: DAY * 14,
};

const EVENTS = {
  maxOpen: 30,
  perSession: 5,
  confidenceFloor: 0.6,
  pastLimitMs: HOUR * 2,
  askAfterMs: MIN * 45,
  dropAfterMs: DAY * 7,
};

const JOBS = { tickMs: MIN, retryBaseMs: MIN * 2, leaseMs: MIN * 5 };

const BACKUP = {
  keepMonthly: 12,
  keepWeekly: 4,
  keepDaily: 7,
  minIntervalMs: HOUR * 20,
  firstCheckMs: MIN * 10,
};

// ── stored vocabularies (ordered: the order is part of the contract) ────────────────────────
const MEMORY_TYPES = [
  'identity', 'preference', 'relationship', 'project', // who the user is, likes, knows, works on
  'routine', 'event', 'opinion', 'instruction', // habits, dated happenings, views, standing orders
  'other',
];
// For these types a newer fact replaces the older one rather than standing beside it.
const SINGLE_VALUED_TYPES = new Set(['instruction', 'opinion', 'routine', 'preference', 'identity']);
// Lifecycle of a memory row.
const MEMORY_STATUSES = ['candidate', 'active', /* replaced */ 'superseded', /* withdrawn */ 'retracted'];
// How a memory came about (memories.origin).
const ORIGINS = [
  'stated', 'inferred', 'assistant_tool', // said by the user, concluded, saved by the assistant
  'manual', 'imported', 'agent_action', // typed on the memory page, from a file, done by an agent
];
// Older provenance column; rows from before schema v2 carry 'legacy'.
const MEMORY_SOURCES = ['user_said', 'inferred', /* file */ 'imported', 'tool', 'legacy'];
const INFERRED_MAX_CONFIDENCE = 0.9;
// Turn channels. Older builds wrote 'hermes'; it stays valid.
const CHANNELS = ['voice', 'hermes', 'awareness', 'remote'];
// Who spoke a turn.
const SPEAKERS = ['user', 'assistant', 'awareness'];
// The three assistant minds that read memory.
const MINDS = ['voice', 'hermes', 'awareness'];

// turns.flags bit values.
const TURN_FLAGS = { forgotten: 32, truncated: 16, automated: 8, redacted: 4, external: 2, recalled: 1 };

// Text opening with one of these came from software, not from a person speaking.
const AUTOMATED_PREFIXES = [
  '[Automated record',
  // notes and requests the app itself sends through the brain
  '[Memory note via Jarvis',
  '[Memory request via Jarvis',
  // older marker forms
  '[MEMORY NOTE]',
  '[SYSTEM_MEMORY_INJECTION]',
];

module.exports = {
  MIN, HOUR, DAY,
  FILES, LIMITS, BUDGETS, BRAIN_CARD, CORRECTIONS, SEARCH, AGENT, DIGEST, REVIEW,
  INTENTIONS, EVENTS, JOBS, BACKUP,
  MEMORY_TYPES, SINGLE_VALUED_TYPES, MEMORY_STATUSES, ORIGINS, MEMORY_SOURCES,
  INFERRED_MAX_CONFIDENCE, CHANNELS, SPEAKERS, MINDS, TURN_FLAGS, AUTOMATED_PREFIXES,
};
