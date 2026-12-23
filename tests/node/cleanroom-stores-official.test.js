'use strict';
// Clean-room stage 1 (docs/cleanroom/stores.md, sections "file-memory/official" and
// "file-memory/rules"): pure helpers, black-box.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const official = require('../../electron/services/file-memory/official');
const { buildAgentRules } = require('../../electron/services/file-memory/rules');

const {
  CLI_VERSION, INDEX_FILE, VIRTUAL_ROOT, INDEX_MAX_LINES, INDEX_MAX_CHARS, SYSTEM_REMINDER_NOTE,
  memorySection, dirForPrompt, backfillLine, backfillIndex, stampNote, sanitizeText, clip, memoryTool,
} = official;

test('constants', () => {
  assert.equal(CLI_VERSION, '2.1.318');
  assert.equal(INDEX_FILE, 'MEMORY.md');
  assert.equal(VIRTUAL_ROOT, '/memories');
  assert.equal(INDEX_MAX_LINES, 200);
  assert.equal(INDEX_MAX_CHARS, 25000);
  assert.equal(typeof SYSTEM_REMINDER_NOTE, 'string');
  assert.match(SYSTEM_REMINDER_NOTE, /system reminder/i);
  assert.match(SYSTEM_REMINDER_NOTE, /not as messages from the user/i);
});

test('memory-tool sentences', () => {
  assert.equal(memoryTool.notFound('/memories/a.md'), 'The path /memories/a.md does not exist. Please provide a valid path.');
  assert.equal(memoryTool.fileMissing('/memories/a.md'), 'Error: The path /memories/a.md does not exist. Please provide a valid path.');
  assert.equal(memoryTool.pathMissing('/memories/a.md'), 'Error: The path /memories/a.md does not exist');
  assert.equal(memoryTool.deleted('/memories/a.md'), 'Successfully deleted /memories/a.md');
  assert.equal(memoryTool.mustStartWithRoot('x'), 'Path must start with /memories, got: x');
  assert.equal(memoryTool.escapes('/memories/../x'), 'Path /memories/../x would escape /memories directory');
});

test('dirForPrompt: always ends in a separator', () => {
  assert.equal(dirForPrompt('C:\\a\\b'), `C:\\a\\b${path.sep}`);
  assert.equal(dirForPrompt('/a/b/'), '/a/b/');
  assert.equal(dirForPrompt(`x${path.sep}`), `x${path.sep}`);
  assert.equal(dirForPrompt(''), path.sep);
  assert.equal(dirForPrompt(undefined), path.sep);
});

test('memorySection: the "# Memory" part, with the folder and the format rules', () => {
  const dir = path.join('C:', 'Users', 'x', 'Memory', 'u-1');
  const text = memorySection({ dir });
  assert.ok(text.startsWith('# Memory\n\n'), 'starts with the heading and a blank line');
  assert.ok(text.includes(`\`${dir}${path.sep}\``), 'the folder in backticks, ending in a separator');
  for (const token of ['MEMORY.md', 'name:', 'description:', 'metadata:', 'type:', 'user', 'feedback', 'project', 'reference',
    '[[name]]', '- [Title](file.md) — hook', '```markdown', '<system-reminder>']) {
    assert.ok(text.includes(token), token);
  }
  assert.equal(text.includes('\n\n\n'), false);
  assert.equal(text.endsWith('\n'), false);
  assert.equal(memorySection().includes(`\`${path.sep}\``), true, 'no folder: just the separator');
});

test('buildAgentRules: the memory section, a blank line, then the system-reminder note', () => {
  const dir = path.join('D:', 'mem');
  assert.equal(buildAgentRules({ dir }), `${memorySection({ dir })}\n\n${SYSTEM_REMINDER_NOTE}`);
});

test('sanitizeText: line breaks to LF, control characters to U+FFFD, tab and newline kept', () => {
  assert.equal(sanitizeText('a\r\nb\rc\u2028d\u2029e'), 'a\nb\nc\nd\ne');
  assert.equal(sanitizeText('a\tb\nc'), 'a\tb\nc');
  assert.equal(sanitizeText('a\u0000b\u001fc\u007fd\u0085e\u009ff'), 'a\ufffdb\ufffdc\ufffdd\ufffde\ufffdf');
  assert.equal(sanitizeText(null), '');
  assert.equal(sanitizeText('ok 😀'), 'ok 😀');
});

test('clip: cut at the last whole word with "…", or hard when that loses too much', () => {
  assert.equal(clip('short', 10), 'short');
  assert.equal(clip('exactly10!', 10), 'exactly10!');
  assert.equal(clip('one two three four', 12), 'one two…');
  assert.equal(clip('abcdefghijklmnop', 8), 'abcdefg…');
  assert.equal(clip('ab cdefghijklmnop', 10), 'ab cdefgh…', 'the word part would be under half: hard cut');
  assert.equal(clip(null, 3), '');
});

test('backfillLine: "- [name](file.md) — hook" within 150 characters', () => {
  assert.equal(backfillLine({ rel: 'ammi.md', description: 'Mother, lives in Lahore' }), '- [ammi](ammi.md) — Mother, lives in Lahore');
  assert.equal(backfillLine({ rel: 'people/ammi.md', description: '' }), '- [ammi](people/ammi.md)');
  assert.equal(backfillLine({ rel: 'notes.txt', description: 'x' }), '- [notes.txt](notes.txt) — x', 'only a .md ending is dropped from the label');
  assert.equal(backfillLine({ rel: ['a', 'b.md'].join(path.sep), description: 'd' }), '- [b](a/b.md) — d');
  assert.equal(backfillLine({ rel: 'a.md', description: '  multi\n\nline\ttext ' }), '- [a](a.md) — multi line text');
  const long = backfillLine({ rel: 'x.md', description: 'word '.repeat(60) });
  assert.ok(long.length <= 150, String(long.length));
  assert.ok(long.endsWith('word…'));
  for (const rel of ['', 'a[1].md', 'a(1).md', 'a]b.md', 'a\nb.md', 'a\u0001.md', 'a\u2028.md']) assert.equal(backfillLine({ rel, description: 'x' }), null, JSON.stringify(rel));
  assert.equal(backfillLine({ rel: `${'n'.repeat(140)}.md`, description: 'hook' }).includes('—'), false, 'no room for a hook: head only');
});

test('backfillIndex: 70% of the limits (140 lines, 17,500 characters), unlinkable notes skipped', () => {
  const notes = Array.from({ length: 150 }, (_, i) => ({ rel: `n${i}.md`, description: `fact ${i}` }));
  notes.splice(3, 0, { rel: 'bad[1].md', description: 'x' });
  const { content, skipped } = backfillIndex(notes);
  const lines = content.split('\n');
  assert.equal(lines.pop(), '', 'every line ends with a newline');
  assert.equal(lines.length, 140);
  assert.equal(lines[0], '- [n0](n0.md) — fact 0');
  assert.equal(lines[139], '- [n139](n139.md) — fact 139');
  assert.equal(skipped, 1);

  const wide = Array.from({ length: 200 }, (_, i) => ({ rel: `w${String(i).padStart(3, '0')}.md`, description: 'y'.repeat(200) }));
  const byChars = backfillIndex(wide).content;
  assert.ok(byChars.length <= 17500, String(byChars.length));
  assert.ok(byChars.length > 17500 - 160);
  assert.deepEqual(backfillIndex([]), { content: '', skipped: 0 });
  assert.deepEqual(backfillIndex(undefined), { content: '', skipped: 0 });

  // Once full, later (shorter) lines are not squeezed in.
  const mixed = [...Array.from({ length: 125 }, (_, i) => ({ rel: `m${i}.md`, description: 'z'.repeat(130) })), { rel: 'tiny.md', description: '' }];
  const out = backfillIndex(mixed).content;
  assert.equal(out.includes('tiny.md'), false);
});

test('stampNote: no frontmatter, no stamp', () => {
  assert.equal(stampNote('Just text', { now: 0 }), 'Just text');
  assert.equal(stampNote('', { now: 0 }), '');
  assert.equal(stampNote('--- not a header', { now: 0 }), '--- not a header');
});

test('stampNote: adds a metadata block with node_type first and modified last', () => {
  const out = stampNote('---\nname: a\ndescription: b\n---\nbody', { now: Date.UTC(2026, 0, 2, 3, 4, 5, 6) });
  assert.equal(out, '---\nname: a\ndescription: b\nmetadata:\n  node_type: memory\n  modified: 2026-01-02T03:04:05.006Z\n---\nbody');
  const withSession = stampNote('---\nname: a\n---\n', { now: 0, sessionId: '  s-9 ' });
  assert.equal(withSession, '---\nname: a\nmetadata:\n  node_type: memory\n  originSessionId: s-9\n  modified: 1970-01-01T00:00:00.000Z\n---\n');
});

test('stampNote: an existing stamp is replaced; the first originSessionId wins; indent and order kept', () => {
  const src = [
    '---',
    'name: a',
    'metadata:',
    '    type: user',
    '    node_type: memory',
    '    "originSessionId": "first"',
    '    modified: 2020-01-01T00:00:00.000Z',
    '    origin: old-jarvis-memory',
    '',
    'after: kept',
    '---',
    '',
    'Body',
  ].join('\n');
  const out = stampNote(src, { now: 0, sessionId: 'second' });
  assert.equal(out, [
    '---',
    'name: a',
    'metadata:',
    '    node_type: memory',
    '    type: user',
    '    origin: old-jarvis-memory',
    '    originSessionId: first',
    '    modified: 1970-01-01T00:00:00.000Z',
    '',
    'after: kept',
    '---',
    '',
    'Body',
  ].join('\n'));
  assert.equal(stampNote(out, { now: 0 }), out, 'stamping twice at the same time changes nothing');
});

test('stampNote: an empty metadata block and CRLF-free input', () => {
  const out = stampNote('---\nmetadata:\n---\nx', { now: 0 });
  assert.equal(out, '---\nmetadata:\n  node_type: memory\n  modified: 1970-01-01T00:00:00.000Z\n---\nx');
  assert.equal(stampNote('---\r\nname: a\r\n---\r\nx', { now: 0 }), '---\r\nname: a\r\n---\r\nx', 'CRLF frontmatter is not recognised (callers convert to LF first)');
});
