import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { hermeticEnv } from './_git.js';
import { oracle, oracleLines, rng } from './_lineOracle.js';
import { hostile, opWorld } from './_ops.js';

// A seeded randomized differential test of Ignore-whitespace selections: random small files whose edits include
// whitespace-only ones (leading spaces or tabs, trailing spaces, a final newline gained or lost), a random selection of
// the `-w` diff's change lines, stage.mapLines and then the write op (stage / unstage / discard / stash) at context 0,
// 3 and full against real git. An oracle with its own run/span code picks the real change lines from the `-w` diff's
// line numbers (end-of-file rule included), predicts every refusal, and the line-number oracle (_lineOracle.js) gives
// the bytes.

const SEED = 0x5157;
const CASES = 10; // per (action, context)
const CONTEXTS = [0, 3, 'full'];
const ACTIONS = ['stage', 'unstage', 'discard', 'stash'];
const LETTERS = ['a', 'b', 'c'];
const VARIANTS = ['', '  ', '\t'];

function randomPair(r) {
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const line = () => `${pick(VARIANTS)}${pick(LETTERS)}${r() < 0.2 ? ' ' : ''}`;
  const respace = (l) => {
    const core = l.trim();
    let v;
    do v = `${pick(VARIANTS)}${core}${r() < 0.3 ? pick([' ', '\t']) : ''}`; while (v === l);
    return v;
  };
  const base = Array.from({ length: 2 + Math.floor(r() * 7) }, line);
  const edited = [];
  for (const l of base) {
    const x = r();
    if (x < 0.1) continue; // delete
    if (x < 0.3) { edited.push(line()); continue; } // replace
    if (x < 0.55) { edited.push(respace(l)); continue; } // whitespace-only
    edited.push(l);
    if (x > 0.85) edited.push(line()); // insert after
  }
  const text = (ls, nl) => ls.join('\n') + (nl ? '\n' : '');
  return { base: text(base, r() < 0.6), edited: text(edited.length ? edited : [line()], r() < 0.6) };
}

const key = (l) => (l.kind === 'del' ? `-${l.oldNo}` : `+${l.newNo}`);
const change = (l) => l.kind !== 'context';

/** The `-w` selection's ranges per side: runs of selected change lines inside one shown hunk, context between them included. */
function spansOf(wsFd, selected) {
  const spans = { old: [], new: [] };
  for (const h of wsFd.hunks) {
    let run = [];
    const flush = () => {
      const lo = run.filter((l) => l.kind !== 'add').map((l) => l.oldNo);
      const ln = run.filter((l) => l.kind !== 'del').map((l) => l.newNo);
      if (lo.length) spans.old.push([Math.min(...lo), Math.max(...lo)]);
      if (ln.length) spans.new.push([Math.min(...ln), Math.max(...ln)]);
      run = [];
    };
    let pending = [];
    for (const l of h.lines) {
      if (!change(l)) { if (run.length) pending.push(l); continue; }
      if (selected.has(l)) { run.push(...pending, l); pending = []; } else { flush(); pending = []; }
    }
    flush();
  }
  return spans;
}

/** Whether a line without its terminator ends up anywhere but last: the patch would need the newline change too. */
const orphansNewline = (lines) => lines.slice(0, -1).some((l) => !l.endsWith('\n'));

/**
 * The expected outcome of mapping `selected` (lines of `wsFd`) onto `realFd`: `{refused}` or `{picked: Set of realFd
 * lines, hidden: Set}`. `directions` are the oracle directions the action's write builds (true = forward).
 */
function expect(wsFd, realFd, selected, directions, oldText, newText) {
  const spans = spansOf(wsFd, selected);
  const inSpan = (l) => (l.kind === 'del' ? spans.old : spans.new).some(([a, b]) => (l.kind === 'del' ? l.oldNo : l.newNo) >= a && (l.kind === 'del' ? l.oldNo : l.newNo) <= b);
  const shown = new Set(wsFd.hunks.flatMap((h) => h.lines.filter(change).map(key)));
  const picked = new Set(realFd.hunks.flatMap((h) => h.lines.filter((l) => change(l) && inSpan(l))));
  if (!picked.size) return { refused: 'SELECTION_UNSUPPORTED' };
  const ok = (set) => directions.every((fwd) => !orphansNewline(oracleLines(realFd, set, fwd, oldText, newText)));
  if (!ok(picked)) {
    const before = picked.size;
    for (const h of realFd.hunks) {
      for (let i = 0; i < h.lines.length;) {
        if (!change(h.lines[i])) { i++; continue; }
        const block = [];
        while (i < h.lines.length && change(h.lines[i])) block.push(h.lines[i++]);
        if (block.some((l) => l.noNewline)) for (const l of block) if (!shown.has(key(l))) picked.add(l);
      }
    }
    if (picked.size === before || !ok(picked)) return { refused: 'SELECTION_UNSUPPORTED' };
  }
  return { picked, hidden: new Set([...picked].filter((l) => !shown.has(key(l)))) };
}

const DIRECTIONS = { stage: [true], unstage: [false], discard: [false], stash: [true, false] };

test(`Ignore-whitespace selections match the oracle against real git (seed ${SEED}, ${CASES} cases × ${ACTIONS.join('/')} × context 0/3/full)`, { timeout: 180_000 }, async (t) => {
  const w = await opWorld(t);
  const r = rng(SEED);
  const cases = [];
  for (const action of ACTIONS) for (const context of CONTEXTS) for (let i = 0; i < CASES; i++) {
    cases.push({ action, context, file: `${action}-${context}-${i}.txt`, ...randomPair(r) });
  }
  for (const c of cases) w.repo.write(c.file, c.base);
  w.repo.write('.keep', 'k\n');
  w.repo.git('add', '-A');
  w.repo.git('commit', '-q', '-m', 'bases');
  for (const c of cases) w.repo.write(c.file, c.edited);
  w.repo.git('add', '--', ...cases.filter((c) => c.action === 'unstage').map((c) => c.file));
  hostile(w.repo);
  const sh = (args) => execFileSync('git', ['-C', w.repo.dir, ...args], { env: hermeticEnv(w.repo.home) }).toString('latin1');
  const blob = (spec) => sh(['cat-file', 'blob', spec]);
  const disk = (p) => fs.readFileSync(path.join(w.repo.dir, p)).toString('latin1');

  const tally = { applied: 0, refused: 0, hidden: 0, skipped: 0 };
  for (const c of cases) {
    const source = { kind: c.action === 'unstage' ? 'staged' : 'unstaged' };
    const wsFd = await w.op('diff.file', { source, path: c.file, context: c.context, whitespace: 'all' });
    const changes = wsFd.hunks.flatMap((h) => h.lines.filter(change));
    if (!changes.length) { tally.skipped++; continue; }
    // A third of the cases select every change line (Stage hunk on each hunk), the rest a random subset.
    const whole = r() < 1 / 3;
    const selected = new Set(changes.filter(() => whole || r() < 0.5));
    if (!selected.size) selected.add(changes[Math.floor(r() * changes.length)]);
    const hunks = wsFd.hunks.map((h) => ({ header: h.header, lines: h.lines.flatMap((l, index) => (selected.has(l) ? [{ index, text: l.text }] : [])) })).filter((h) => h.lines.length);
    const realFd = await w.op('diff.file', { source, path: c.file, context: c.context, whitespace: 'none' });
    const want = expect(wsFd, realFd, selected, DIRECTIONS[c.action], c.base, c.edited);
    const label = `${c.action} ctx=${c.context} ${JSON.stringify(c.base)} → ${JSON.stringify(c.edited)} picked ${JSON.stringify([...selected].map(key))}`;
    const before = { index: blob(`:${c.file}`), disk: disk(c.file) };
    let m;
    try {
      m = await w.op('stage.mapLines', { action: c.action, path: c.file, context: c.context, hunks });
    } catch (e) {
      assert.equal(e.code, want.refused, `${label}: ${e.message}`);
      assert.deepEqual({ index: blob(`:${c.file}`), disk: disk(c.file) }, before, label);
      tally.refused++;
      continue;
    }
    assert.equal(want.refused, undefined, `${label}: mapped, but the oracle refuses`);
    const realLines = realFd.hunks.flatMap((h) => h.lines.filter(change));
    assert.deepEqual(m.lines.map((l) => `${l.kind === 'del' ? '-' : '+'}${l.no}${l.hidden ? 'h' : ''}`),
      realLines.filter((l) => want.picked.has(l)).map((l) => `${key(l)}${want.hidden.has(l) ? 'h' : ''}`), label);
    if (want.hidden.size) tally.hidden++;
    const fwd = oracle(realFd, want.picked, true, c.base, c.edited);
    const rev = oracle(realFd, want.picked, false, c.base, c.edited);
    if (c.action === 'stash') {
      const s = await w.op('stash.pushLines', m.request);
      assert.equal(blob(`${s.oid}:${c.file}`), fwd, `${label} (stash W)`);
      assert.equal(disk(c.file), rev, `${label} (worktree)`);
    } else {
      await w.op({ stage: 'stage.stageLines', unstage: 'stage.unstageLines', discard: 'stage.discardLines' }[c.action], m.request);
      const got = c.action === 'discard' ? disk(c.file) : blob(`:${c.file}`);
      assert.equal(got, c.action === 'stage' ? fwd : rev, label);
    }
    tally.applied++;
  }
  t.diagnostic(JSON.stringify(tally));
  // The run must exercise mostly applied selections, many with hidden edits, and some refusals.
  assert.ok(tally.applied >= cases.length * 0.5, JSON.stringify(tally));
  assert.ok(tally.hidden >= cases.length * 0.15, JSON.stringify(tally));
});
