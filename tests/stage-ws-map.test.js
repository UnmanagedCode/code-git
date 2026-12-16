import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asShown } from '../src/git/stage/selection.js';
import { mapIgnoreWhitespace, withNewlineBlock } from '../src/git/stage/wsMap.js';
import { refused } from './_ops.js';

// mapIgnoreWhitespace / withNewlineBlock over hand-written diff texts: a `-w` diff and the real diff of the same two
// files. Each case states both files; the diffs are what git prints for them.

const HEAD = 'diff --git a/f b/f\n--- a/f\n+++ b/f\n';
const diff = (...hunks) => HEAD + hunks.map((h) => `${h.join('\n')}\n`).join('');
/** A request over `text` naming `picks` = [[hunk index, [line indices]]]. */
function request(text, picks) {
  const hunks = text.split('\n@@').slice(1).map((h) => `@@${h}`.split('\n').filter((l) => l !== '' && !l.startsWith('\\')));
  return picks.map(([hi, idx]) => ({ header: hunks[hi][0], lines: idx.map((i) => ({ index: i, text: hunks[hi][i + 1].slice(1) })) }));
}
/** The mapped lines as `±no text` strings, hidden ones suffixed ` (hidden)`. */
const shownLines = (m) => m.lines.map((l) => `${l.kind === 'del' ? '-' : '+'}${l.no} ${l.text}${l.hidden ? ' (hidden)' : ''}`);

// old: a b c d e — new: A ␣b C ␣d E (b and d reindented).
const WS5 = diff(['@@ -1,5 +1,5 @@', '-a', '+A', ' b', '-c', '+C', ' d', '-e', '+E']);
const REAL5 = diff(['@@ -1,5 +1,5 @@', '-a', '-b', '-c', '-d', '-e', '+A', '+ b', '+C', '+ d', '+E']);

test('a run stops at an unselected visible change: the hidden edits beside it are not mapped', () => {
  const m = mapIgnoreWhitespace(WS5, REAL5, request(WS5, [[0, [0, 1, 6, 7]]]));
  assert.deepEqual(shownLines(m), ['-1 a', '-5 e', '+1 A', '+5 E']);
});

test('a run spanning context lines maps the hidden edits between its selected lines, flagged hidden', () => {
  const m = mapIgnoreWhitespace(WS5, REAL5, request(WS5, [[0, [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => i !== 2 && i !== 5)]]));
  assert.deepEqual(shownLines(m), ['-1 a', '-2 b (hidden)', '-3 c', '-4 d (hidden)', '-5 e', '+1 A', '+2  b (hidden)', '+3 C', '+4  d (hidden)', '+5 E']);
});

test('a run never crosses a shown hunk boundary: the gap between two -w hunks is not mapped', () => {
  // old: a b c — new: A ␣b C, at -U0.
  const ws = diff(['@@ -1 +1 @@', '-a', '+A'], ['@@ -3 +3 @@', '-c', '+C']);
  const real = diff(['@@ -1,3 +1,3 @@', '-a', '-b', '-c', '+A', '+ b', '+C']);
  const m = mapIgnoreWhitespace(ws, real, request(ws, [[0, [0, 1]], [1, [0, 1]]]));
  assert.deepEqual(shownLines(m), ['-1 a', '-3 c', '+1 A', '+3 C']);
});

test('a del-only run spans both sides: a hidden context line inside it brings its real − and + lines', () => {
  // old: a b c — new: ␣␣b.
  const ws = diff(['@@ -1,3 +1 @@', '-a', ' b', '-c']);
  const real = diff(['@@ -1,3 +1 @@', '-a', '-b', '-c', '+  b']);
  const m = mapIgnoreWhitespace(ws, real, request(ws, [[0, [0, 2]]]));
  assert.deepEqual(shownLines(m), ['-1 a', '-2 b (hidden)', '-3 c', '+1   b (hidden)']);
});

test('the leading and trailing context of a selected run is never mapped', () => {
  // old: a b c d e — new: ␣a b C d ␣e; staging the hunk's change lines leaves a and e out.
  const ws = diff(['@@ -1,5 +1,5 @@', ' a', ' b', '-c', '+C', ' d', ' e']);
  const real = diff(['@@ -1,5 +1,5 @@', '-a', '+ a', ' b', '-c', '+C', ' d', '-e', '+ e']);
  const m = mapIgnoreWhitespace(ws, real, request(ws, [[0, [2, 3]]]));
  assert.deepEqual(shownLines(m), ['-3 c', '+3 C']);
});

test('the mapped request names the real diff\'s headers, indices and texts as the UI decodes them', () => {
  // old: a caf\xe9 c — new: A ␣caf\xe9 C; latin1 texts, so \xe9 is one non-UTF-8 byte.
  const ws = diff(['@@ -1,3 +1,3 @@ fn caf\xe9', '-a', '+A', ' caf\xe9', '-c', '+C']);
  const real = diff(['@@ -1,3 +1,3 @@ fn caf\xe9', '-a', '-caf\xe9', '-c', '+A', '+ caf\xe9', '+C']);
  const m = mapIgnoreWhitespace(ws, real, request(ws, [[0, [0, 1, 3, 4]]]).map((h) => ({
    header: asShown(h.header), lines: h.lines.map((l) => ({ ...l, text: asShown(l.text) })),
  })));
  assert.deepEqual(m.hunks, [{
    header: '@@ -1,3 +1,3 @@ fn caf�',
    lines: [[0, 'a'], [1, 'caf�'], [2, 'c'], [3, 'A'], [4, ' caf�'], [5, 'C']].map(([index, text]) => ({ index, text })),
  }]);
  assert.deepEqual(m.lines.map((l) => l.hidden), [false, true, false, false, true, false]);
});

test('a selected line whose number reads differently in the real diff is STALE_DIFF (the file changed between the reads)', () => {
  const ws = diff(['@@ -1,2 +1,2 @@', '-a', '+A', ' b']);
  const real = diff(['@@ -1,2 +1,2 @@', '-a', '+AA', ' b']);
  assert.throws(() => mapIgnoreWhitespace(ws, real, request(ws, [[0, [1]]])), refused('STALE_DIFF'));
});

test('a request that does not match the -w diff is STALE_DIFF', () => {
  assert.throws(() => mapIgnoreWhitespace(WS5, REAL5, [{ header: '@@ -1,5 +1,5 @@', lines: [{ index: 0, text: 'z' }] }]), refused('STALE_DIFF'));
});

test('a selection whose spans hold no real change is SELECTION_UNSUPPORTED', () => {
  const ws = diff(['@@ -1 +1 @@', '-a', '+A']);
  const real = diff(['@@ -5 +5 @@', '-e', '+ e']);
  assert.throws(() => mapIgnoreWhitespace(ws, real, request(ws, [[0, [0, 1]]])), refused('SELECTION_UNSUPPORTED'));
});

test('a file without text hunks is PARTIAL_UNSUPPORTED', () => {
  assert.throws(() => mapIgnoreWhitespace('', REAL5, []), refused('PARTIAL_UNSUPPORTED'));
  assert.throws(() => mapIgnoreWhitespace(`diff --git a/f b/f\nnew file mode 100644\n--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+a\n`, REAL5, []), refused('PARTIAL_UNSUPPORTED'));
});

test('withNewlineBlock adds the end-of-file block\'s hidden lines, never a visible unselected one', () => {
  // old: a x (no final newline) — new: a x y z.
  const ws = diff(['@@ -1,2 +1,4 @@', ' a', ' x', '+y', '+z']);
  const real = diff(['@@ -1,2 +1,4 @@', ' a', '-x', '\\ No newline at end of file', '+x', '+y', '+z']);
  const m = mapIgnoreWhitespace(ws, real, request(ws, [[0, [2]]]));
  assert.deepEqual(shownLines(m), ['+3 y']);
  const ext = withNewlineBlock(ws, real, m);
  assert.deepEqual(shownLines(ext), ['-2 x (hidden)', '+2 x (hidden)', '+3 y']);
  assert.deepEqual(ext.lines.map((l) => l.noNewline), [true, false, false]);
  assert.equal(withNewlineBlock(ws, real, ext), null);
});

test('withNewlineBlock adds nothing when the end-of-file block holds only lines -w showed', () => {
  // old: a x (no final newline) — new: a X y.
  const ws = diff(['@@ -1,2 +1,3 @@', ' a', '-x', '\\ No newline at end of file', '+X', '+y']);
  const real = ws;
  assert.equal(withNewlineBlock(ws, real, mapIgnoreWhitespace(ws, real, request(ws, [[0, [3]]]))), null);
});
