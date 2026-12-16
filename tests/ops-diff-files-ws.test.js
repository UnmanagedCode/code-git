import assert from 'node:assert/strict';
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
