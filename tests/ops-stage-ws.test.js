import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { hermeticEnv } from './_git.js';
import { hostile, noViolations, opWorld, refused } from './_ops.js';

// stage.mapLines against real git, under the hostile config: each test reads the file's diff with diff.file and
// whitespace 'all' (as the UI does with Ignore whitespace on), maps a selection on it, sends the mapped request to the
// write op unchanged, and asserts the exact index / worktree / stash bytes.

const nums = (n) => Array.from({ length: n }, (_, i) => `l${i + 1}`);
const text = (ls) => ls.map((l) => `${l}\n`).join('');
/** `base` with line N (1-based) replaced by `edits[N]`. */
const edit = (base, edits) => base.map((l, i) => edits[i + 1] ?? l);

async function world(t, files) {
  const w = await opWorld(t);
  w.repo.commit(files);
  hostile(w.repo);
  return w;
}
const worktree = (w, p = 'f.txt') => fs.readFileSync(path.join(w.repo.dir, p)).toString();
const indexText = (w, p = 'f.txt') => w.indexBlob(p).toString();
const wsDiff = (w, kind, context, p = 'f.txt') => w.op('diff.file', { source: { kind }, path: p, context, whitespace: 'all' });
/** Every change line of the shown hunks `his` (default: all of them). */
function hunksReq(fd, his = fd.hunks.map((_, i) => i)) {
  return his.map((hi) => {
    const h = fd.hunks[hi];
    return { header: h.header, lines: h.lines.flatMap((l, i) => (l.kind === 'context' ? [] : [{ index: i, text: l.text }])) };
  });
}
/** The change lines of the shown diff whose `±text` is in `picks`. */
function linesReq(fd, picks) {
  const want = new Set(picks);
  return fd.hunks.flatMap((h) => {
    const lines = h.lines.flatMap((l, i) => (l.kind !== 'context' && want.has(`${l.kind === 'del' ? '-' : '+'}${l.text}`) ? [{ index: i, text: l.text }] : []));
    return lines.length ? [{ header: h.header, lines }] : [];
  });
}
const mapLines = (w, action, hunks, context = 3) => w.op('stage.mapLines', { action, path: 'f.txt', context, hunks });
const WRITE = { stage: 'stage.stageLines', unstage: 'stage.unstageLines', discard: 'stage.discardLines' };
/** Maps `req(fd)` over the -w diff and sends the result to the action's write op. Returns the map result. */
async function viaMap(w, action, req, { context = 3, kind = action === 'unstage' ? 'staged' : 'unstaged' } = {}) {
  const fd = await wsDiff(w, kind, context);
  const m = await mapLines(w, action, req(fd), context);
  m.written = await w.op(WRITE[action], m.request);
  return m;
}
const tag = (l) => `${l.kind === 'del' ? '-' : '+'}${l.no}`;
const hiddenOf = (m) => m.lines.filter((l) => l.hidden).map(tag);

const BASE = nums(60).map((l, i) => (i % 2 ? l : `  ${l}`));

test('Stage hunk applies the hidden reindent between its edits, flagged hidden', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const edited = edit(BASE, { 2: 'L2', 3: `    ${BASE[2].trim()}`, 4: 'L4' });
  w.repo.write('f.txt', text(edited));
  const m = await viaMap(w, 'stage', (fd) => hunksReq(fd));
  assert.equal(indexText(w), text(edited));
  assert.deepEqual(hiddenOf(m), ['-3', '+3']);
  assert.deepEqual(m.lines.map(tag), ['-2', '-3', '-4', '+2', '+3', '+4']);
  assert.equal(m.request.path, 'f.txt');
  assert.equal(m.request.context, 3);
  noViolations(w.cc);
});

test('only the mapped range is staged: reindents in the hunk\'s context and in a whitespace-only hunk stay unstaged', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const re = (n) => `\t${BASE[n - 1].trim()}`;
  const edited = edit(BASE, { 8: re(8), 10: 'L10', 11: re(11), 12: 'L12', 14: re(14), 50: re(50) });
  w.repo.write('f.txt', text(edited));
  const m = await viaMap(w, 'stage', (fd) => { assert.equal(fd.hunks.length, 1); return hunksReq(fd); });
  assert.equal(indexText(w), text(edit(BASE, { 10: 'L10', 11: re(11), 12: 'L12' })));
  assert.deepEqual(hiddenOf(m), ['-11', '+11']);
  assert.equal(worktree(w), text(edited));
});

test('a real hunk spanning two -w hunks: staging the first -w hunk changes its own line only', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const re = (n) => `${BASE[n - 1].trim()}   `;
  const edited = edit(BASE, { 10: 'L10', 13: re(13), 14: re(14), 15: re(15), 16: re(16), 17: re(17), 20: 'L20' });
  w.repo.write('f.txt', text(edited));
  await viaMap(w, 'stage', (fd) => { assert.equal(fd.hunks.length, 2); return hunksReq(fd, [0]); });
  assert.equal(indexText(w), text(edit(BASE, { 10: 'L10' })));
  // The reindents are whitespace-only, so line 20 is now the only -w hunk.
  await viaMap(w, 'stage', (fd) => { assert.equal(fd.hunks.length, 1); return hunksReq(fd); });
  assert.equal(indexText(w), text(edit(BASE, { 10: 'L10', 20: 'L20' })));
});

test('a selected + whose old line differs in whitespace too: exactly the new line\'s bytes are staged, the old line kept', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  w.repo.write('f.txt', text(edit(BASE, { 5: '      L5' })));
  const m = await viaMap(w, 'stage', (fd) => linesReq(fd, ['+      L5']));
  const kept = [...BASE];
  kept.splice(5, 0, '      L5');
  assert.equal(indexText(w), text(kept));
  assert.deepEqual(hiddenOf(m), []);
});

test('a selection across -w hunks: a hidden edit inside a hunk run is staged, the gap\'s reindent is not', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const re = (n) => `${BASE[n - 1]} `;
  const edited = edit(BASE, { 10: 'L10', 11: re(11), 12: 'L12', 20: re(20), 30: 'L30' });
  w.repo.write('f.txt', text(edited));
  const m = await viaMap(w, 'stage', (fd) => { assert.equal(fd.hunks.length, 2); return hunksReq(fd); });
  assert.equal(indexText(w), text(edit(BASE, { 10: 'L10', 11: re(11), 12: 'L12', 30: 'L30' })));
  assert.deepEqual(hiddenOf(m), ['-11', '+11']);
});

test('Full scope: one hunk, so a range applies every hidden edit between its first and last selected line', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const re = (n) => `${BASE[n - 1]} `;
  const edited = edit(BASE, { 10: 'L10', 20: re(20), 30: 'L30', 40: re(40) });
  w.repo.write('f.txt', text(edited));
  await viaMap(w, 'stage', (fd) => hunksReq(fd), { context: 'full' });
  assert.equal(indexText(w), text(edit(BASE, { 10: 'L10', 20: re(20), 30: 'L30' })));
});

for (const context of [0, 3]) {
  test(`no final newline, context ${context}: staging the added line pulls in the hidden end-of-file change`, async (t) => {
    const w = await world(t, { 'f.txt': 'a\nb\nx' });
    w.repo.write('f.txt', 'a\nb\nx\ny\n');
    const m = await viaMap(w, 'stage', (fd) => linesReq(fd, ['+y']), { context });
    assert.equal(indexText(w), 'a\nb\nx\ny\n');
    assert.deepEqual(m.lines.map((l) => [tag(l), l.hidden, l.noNewline]), [['-3', true, true], ['+3', true, false], ['+4', false, false]]);
  });
}

test('no final newline: a visible newline change left out is SELECTION_UNSUPPORTED from mapLines, nothing written', async (t) => {
  const w = await world(t, { 'f.txt': 'a\nb\nx' });
  w.repo.write('f.txt', 'a\nb\nX\ny\n');
  const fd = await wsDiff(w, 'unstaged', 3);
  await assert.rejects(mapLines(w, 'stage', linesReq(fd, ['+y'])), refused('SELECTION_UNSUPPORTED'));
  assert.equal(indexText(w), 'a\nb\nx');
});

test('unstage from the staged view restores HEAD\'s bytes over the span, hidden edits included', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const re = (n) => `\t${BASE[n - 1].trim()}`;
  const edited = edit(BASE, { 2: re(2), 4: 'L4', 5: re(5), 6: 'L6', 30: 'L30' });
  w.repo.write('f.txt', text(edited));
  w.repo.git('add', 'f.txt');
  const m = await viaMap(w, 'unstage', (fd) => hunksReq(fd, [0]));
  assert.equal(indexText(w), text(edit(BASE, { 2: re(2), 30: 'L30' })));
  assert.deepEqual(hiddenOf(m), ['-5', '+5']);
});

test('unstage on an unborn HEAD and on an added file is PARTIAL_UNSUPPORTED', async (t) => {
  const w = await world(t, { 'f.txt': 'a\n' });
  const any = [{ header: '@@ -1 +1 @@', lines: [{ index: 0, text: 'x' }] }];
  w.repo.write('new.txt', 'n\n');
  w.repo.git('add', 'new.txt');
  await assert.rejects(w.op('stage.mapLines', { action: 'unstage', path: 'new.txt', hunks: any }), refused('PARTIAL_UNSUPPORTED'));
  await assert.rejects(w.op('stage.mapLines', { action: 'stage', path: 'new.txt', hunks: any }), refused('PARTIAL_UNSUPPORTED'));
  const unborn = await opWorld(t, { name: 'unborn' });
  unborn.repo.write('a.txt', 'a\n');
  unborn.repo.git('add', 'a.txt');
  await assert.rejects(unborn.op('stage.mapLines', { action: 'unstage', path: 'a.txt', hunks: any }), refused('PARTIAL_UNSUPPORTED'));
});

test('discard removes the span\'s changes, hidden ones included; its patch applied forward restores them', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const re = (n) => `${BASE[n - 1]}\t`;
  const edited = edit(BASE, { 10: 'L10', 11: re(11), 12: 'L12', 13: re(13), 30: 'L30' });
  w.repo.write('f.txt', text(edited));
  const m = await viaMap(w, 'discard', (fd) => hunksReq(fd, [0]));
  assert.equal(worktree(w), text(edit(BASE, { 13: re(13), 30: 'L30' })));
  assert.equal(indexText(w), text(BASE));
  assert.deepEqual(hiddenOf(m), ['-11', '+11']);
  execFileSync('git', ['-C', w.repo.dir, '--work-tree=.', 'apply', '--whitespace=nowarn', '-'], { input: Buffer.from(m.written.patchB64, 'base64'), env: hermeticEnv(w.repo.home) });
  assert.equal(worktree(w), text(edited));
});

test('stash.pushLines with the mapped request stashes the span and takes it out of the worktree', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const re = (n) => `${BASE[n - 1]}  `;
  const edited = edit(BASE, { 10: 'L10', 11: re(11), 12: 'L12', 30: 'L30' });
  w.repo.write('f.txt', text(edited));
  const fd = await wsDiff(w, 'unstaged', 3);
  const m = await mapLines(w, 'stash', hunksReq(fd, [0]));
  assert.deepEqual(hiddenOf(m), ['-11', '+11']);
  const r = await w.op('stash.pushLines', { ...m.request, message: 'ws' });
  assert.equal(w.raw('show', `${r.oid}:f.txt`).toString(), text(edit(BASE, { 10: 'L10', 11: re(11), 12: 'L12' })));
  assert.equal(worktree(w), text(edit(BASE, { 30: 'L30' })));
  assert.equal(indexText(w), text(BASE));
});

test('a file edited between the map and the write fails the write, and nothing changes', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const re = (n) => ` ${BASE[n - 1]}`;
  w.repo.write('f.txt', text(edit(BASE, { 10: 'L10', 11: re(11), 12: 'L12' })));
  const fd = await wsDiff(w, 'unstaged', 3);
  const m = await mapLines(w, 'stage', hunksReq(fd));
  const raced = text(edit(BASE, { 10: 'L10', 11: `${re(11)}!`, 12: 'L12' }));
  w.repo.write('f.txt', raced);
  await assert.rejects(w.op('stage.stageLines', m.request), (e) => ['STALE_DIFF', 'GIT_FAILED'].includes(e.code));
  assert.equal(indexText(w), text(BASE));
  assert.equal(worktree(w), raced);
});

test('stage.mapLines writes nothing', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  w.repo.write('f.txt', text(edit(BASE, { 10: 'L10', 11: `${BASE[10]} `, 12: 'L12' })));
  const indexFile = path.join(w.repo.dir, '.git', 'index');
  const before = { bytes: fs.readFileSync(indexFile), mtime: fs.statSync(indexFile).mtimeMs, wt: worktree(w) };
  const fd = await wsDiff(w, 'unstaged', 3);
  for (const action of ['stage', 'discard', 'stash']) await mapLines(w, action, hunksReq(fd));
  assert.deepEqual(fs.readFileSync(indexFile), before.bytes);
  assert.equal(fs.statSync(indexFile).mtimeMs, before.mtime);
  assert.equal(worktree(w), before.wt);
});

test('stage.mapLines BAD_PARAMS: unknown action, a whitespace key, missing hunks', async (t) => {
  const w = await world(t, { 'f.txt': text(BASE) });
  const hunks = [{ header: '@@ -1 +1 @@', lines: [{ index: 0, text: 'x' }] }];
  for (const p of [
    { action: 'commit', path: 'f.txt', hunks },
    { action: 'toString', path: 'f.txt', hunks },
    { path: 'f.txt', hunks },
    { action: 'stage', path: 'f.txt', hunks, whitespace: 'all' },
    { action: 'stage', path: 'f.txt' },
  ]) await assert.rejects(w.op('stage.mapLines', p), refused('BAD_PARAMS'), JSON.stringify(p));
});

// Invariant: mapLines' result.lines[].text (what the hidden-line previews render) is decoded as the UI shows the diff
// (UTF-8, invalid bytes as U+FFFD), like result.request's texts; and the mapped request still stages the exact bytes.
test('mapLines decodes lines[].text as the diff is shown: UTF-8 characters kept, invalid bytes replaced', async (t) => {
  const bytes = (...parts) => Buffer.concat(parts.map((p) => (typeof p === 'number' ? Buffer.from([p]) : Buffer.from(p, 'utf8'))));
  const base = bytes('a\n', 'café\n', 'x', 0xff, '\n', 'z\n');
  const edited = bytes('A\n', '  café\n', '\tx', 0xff, '\n', 'Z\n');
  const w = await world(t, { 'f.txt': base });
  w.repo.write('f.txt', edited);
  const m = await viaMap(w, 'stage', (fd) => hunksReq(fd));
  assert.deepEqual(m.lines.map((l) => [tag(l), l.text, l.hidden]), [
    ['-1', 'a', false], ['-2', 'café', true], ['-3', 'x�', true], ['-4', 'z', false],
    ['+1', 'A', false], ['+2', '  café', true], ['+3', '\tx�', true], ['+4', 'Z', false],
  ]);
  assert.deepEqual(m.request.hunks.flatMap((h) => h.lines.map((l) => l.text)), m.lines.map((l) => l.text));
  assert.deepEqual(w.indexBlob('f.txt'), edited);
});
