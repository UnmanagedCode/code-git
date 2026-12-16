import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';
import { hostile, noViolations, opWorld } from './_ops.js';

// diff.files under a whitespace flag, against real git: git lists a file whose only change is whitespace in --raw but
// leaves it out of --numstat (index → worktree, HEAD → index and commit diffs alike).

const lines = (n, f) => Array.from({ length: n }, (_, i) => `${f(i + 1)}\n`).join('');
const BASE = {
  'ws.txt': lines(6, (i) => `  w${i}`),
  'edit.txt': lines(6, (i) => `  e${i}`),
  'move.txt': lines(6, (i) => `  m${i}`),
  'keep.txt': 'k\n',
};
const EDITED = {
  'ws.txt': lines(6, (i) => (i === 3 ? `\tw${i}` : `  w${i}`)),
  'edit.txt': lines(6, (i) => (i === 2 ? `\te${i}` : i === 4 ? '  E4' : `  e${i}`)),
};
const row = (f) => [f.path, f.oldPath, f.status, f.added, f.deleted];

/** The world with the edits and a whitespace-only rename move.txt → moved.txt, in the worktree (staged: also added). */
async function world(t, staged) {
  const w = await opWorld(t);
  w.repo.commit(BASE);
  for (const [p, c] of Object.entries(EDITED)) w.repo.write(p, c);
  w.repo.git('mv', 'move.txt', 'moved.txt');
  w.repo.write('moved.txt', lines(6, (i) => (i === 5 ? `m${i}  ` : `  m${i}`)));
  if (staged) w.repo.git('add', '-A');
  hostile(w.repo);
  return w;
}

// Invariant: under a whitespace flag, a file with no content change leaves the list, and every other file keeps its
// own counts; a whitespace-only rename stays a rename with git's own counts.
for (const [kind, staged] of [['unstaged', false], ['staged', true]]) {
  test(`diff.files ${kind}, whitespace all: the whitespace-only file leaves the list, the others keep their own counts`, async (t) => {
    const w = await world(t, staged);
    const all = await w.op('diff.files', { source: { kind }, whitespace: 'all' });
    const none = await w.op('diff.files', { source: { kind }, whitespace: 'none' });
    const tracked = (r) => r.files.filter((f) => f.status !== '?').map(row);
    assert.deepEqual(tracked(none).find((r) => r[0] === 'ws.txt'), ['ws.txt', null, 'M', 1, 1]);
    assert.deepEqual(tracked(all).filter((r) => r[0] === 'ws.txt'), []);
    assert.deepEqual(tracked(all).find((r) => r[0] === 'edit.txt'), ['edit.txt', null, 'M', 1, 1]);
    if (staged) assert.deepEqual(tracked(all).find((r) => r[0] === 'moved.txt'), ['moved.txt', 'move.txt', 'R', 0, 0]);
    for (const ws of ['eol', 'change']) await w.op('diff.files', { source: { kind }, whitespace: ws });
    noViolations(w.cc);
  });
}

test('diff.files of a commit, whitespace all: the whitespace-only file leaves the list; the rename keeps its pair and counts', async (t) => {
  const w = await world(t, true);
  w.repo.git('commit', '-q', '-m', 'change');
  const r = await w.op('diff.files', { source: { kind: 'commit', rev: 'HEAD' }, whitespace: 'all' });
  assert.deepEqual(r.files.map(row).sort(), [['edit.txt', null, 'M', 1, 1], ['moved.txt', 'move.txt', 'R', 0, 0]]);
});

// Invariant: paths are joined on their bytes and decoded only for display. Two paths that differ only in invalid UTF-8
// bytes (both shown as `a�.txt`) never share or swap records: with and without a whitespace flag, in diff.files
// (staged, unstaged, commit) and graph.commit, each keeps its own oids and counts in git's byte order, and a
// whitespace-only one alone leaves a whitespace-flagged list. A valid multi-byte path (`café.txt`) comes back intact.
test('paths differing only in invalid UTF-8 bytes keep their own records in diff.files and graph.commit', async (t) => {
  const w = await opWorld(t);
  const name = (b) => Buffer.concat([Buffer.from(`${w.repo.dir}/a`), Buffer.from([b]), Buffer.from('.txt')]);
  const put = (b, c) => fs.writeFileSync(name(b), c);
  put(0xfe, '  x\ny\n');
  put(0xff, 'p\n');
  const cafe = `${w.repo.dir}/café.txt`;
  fs.writeFileSync(cafe, 'k\n');
  w.repo.git('add', '-A');
  w.repo.git('commit', '-q', '-m', 'base');
  hostile(w.repo);
  // argv is UTF-8, so the blobs are named by content, not by path.
  const blob = (c) => execFileSync('git', ['hash-object', '--stdin'], { input: c }).toString().trim();
  const fe = blob('  x\ny\n');
  const ff = blob('p\n');
  const ck = blob('k\n');
  put(0xfe, '\tx\ny\n'); // whitespace only
  put(0xff, 'p\nq\nr\ns\n'); // +3
  fs.writeFileSync(cafe, 'm\nn\n'); // +2 -1
  const row = (f) => [f.path, f.oldOid, f.added, f.deleted];
  const S = 'a�.txt';
  const C = [['café.txt', ck, 2, 1]];
  const list = async (kind, whitespace) => (await w.op('diff.files', { source: { kind }, whitespace })).files.filter((f) => f.status === 'M').map(row);
  assert.deepEqual(await list('unstaged', 'all'), [[S, ff, 3, 0], ...C]);
  assert.deepEqual(await list('unstaged', 'none'), [[S, fe, 1, 1], [S, ff, 3, 0], ...C]);
  w.raw('add', '-A');
  assert.deepEqual(await list('staged', 'all'), [[S, ff, 3, 0], ...C]);
  assert.deepEqual(await list('staged', 'none'), [[S, fe, 1, 1], [S, ff, 3, 0], ...C]);
  w.raw('commit', '-q', '-m', 'change');
  const head = w.raw('rev-parse', 'HEAD').toString().trim();
  assert.deepEqual((await w.op('diff.files', { source: { kind: 'commit', rev: head }, whitespace: 'all' })).files.map(row), [[S, ff, 3, 0], ...C]);
  // graph.commit lists no oids: each record's counts are distinct, so a swap or a mis-decoded name shows.
  const c = await w.op('graph.commit', { oid: head });
  assert.deepEqual(c.files.map((f) => [f.path, f.added, f.deleted]), [[S, 1, 1], [S, 3, 0], ['café.txt', 2, 1]]);
});
