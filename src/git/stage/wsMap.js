import { Refusal } from '../../refusals.js';
import { parseFilePatch } from '../parse/diff.js';
import { asShown, changeKey, fileHeader, locate, stale } from './selection.js';

// Maps a selection made on a file's Ignore-whitespace (`-w`) diff onto the file's real diff (docs/protocol.md →
// stage.mapLines). Pure: the op reads both diffs (latin1, same sides, same context) and validates the result. Both
// diffs number the lines of the same two files, so a line number on a side means the same line in each; `-w`'s
// pairing of − and + lines is never used (it may align differently from the real diff).

const isChange = (l) => l.kind !== 'context';
const sideNo = (l) => (l.kind === 'del' ? l.oldNo : l.newNo);

/**
 * The line ranges a selection covers on each side. A run is a stretch of one shown hunk from a selected change line to
 * another with no unselected change line between them; the context lines inside it belong to it, so a whitespace edit
 * `-w` showed as context between selected lines is covered. A run never crosses a shown hunk's end: the gap between
 * two hunks was never shown. Returns `{old: [[from, to]], new: [[from, to]]}`.
 */
function runSpans(hunks, selected) {
  const byHunk = new Map();
  for (const s of selected) byHunk.set(s.hunk, (byHunk.get(s.hunk) ?? new Set()).add(s.index));
  const spans = { old: [], new: [] };
  const close = (lines, from, to) => {
    const run = lines.slice(from, to + 1);
    for (const [side, kind, no] of [['old', 'del', 'oldNo'], ['new', 'add', 'newNo']]) {
      const nos = run.filter((l) => l.kind === kind || l.kind === 'context').map((l) => l[no]);
      if (nos.length) spans[side].push([Math.min(...nos), Math.max(...nos)]);
    }
  };
  for (const [hi, sel] of byHunk) {
    const { lines } = hunks[hi];
    let from = -1;
    let to = -1;
    lines.forEach((l, i) => {
      if (!isChange(l)) return;
      if (sel.has(i)) {
        if (from === -1) from = i;
        to = i;
      } else if (from !== -1) {
        close(lines, from, to);
        from = -1;
      }
    });
    if (from !== -1) close(lines, from, to);
  }
  return spans;
}

const within = (spans, n) => spans.some(([a, b]) => n >= a && n <= b);

/**
 * Refuses STALE_DIFF when a selected `-w` change line's number shows a different text in the real diff: the file
 * changed between the two reads. `-w` prints a change line's own bytes, so they match whenever the real diff has the line.
 */
function assertSameFile(real, selected) {
  const texts = { old: new Map(), new: new Map() };
  for (const h of real) {
    for (const l of h.lines) {
      if (l.oldNo !== null) texts.old.set(l.oldNo, l.text);
      if (l.newNo !== null) texts.new.set(l.newNo, l.text);
    }
  }
  for (const { line } of selected) {
    const t = texts[line.kind === 'del' ? 'old' : 'new'].get(sideNo(line));
    if (t !== undefined && t !== line.text) throw stale(`line ${changeKey(line)} differs between the two reads`);
  }
}

/** `picked` (`hi:li` keys over `real`) as a request over the real diff and its change lines in file order. */
function selectionOf(real, picked, shown) {
  const hunks = [];
  const lines = [];
  real.forEach((h, hi) => {
    const sel = [];
    h.lines.forEach((l, li) => {
      if (!picked.has(`${hi}:${li}`)) return;
      sel.push({ index: li, text: asShown(l.text) });
      lines.push({ kind: l.kind, no: sideNo(l), text: asShown(l.text), noNewline: l.noNewline, hidden: !shown.has(changeKey(l)) });
    });
    if (sel.length) hunks.push({ header: asShown(h.header), lines: sel });
  });
  return { hunks, lines };
}

const parsed = (text) => {
  fileHeader(text);
  const { hunks } = parseFilePatch(text);
  if (!hunks.length) throw new Refusal('PARTIAL_UNSUPPORTED', 'the file has no text hunks: use the whole-file action');
  return hunks;
};
const shownChanges = (hunks) => new Set(hunks.flatMap((h) => h.lines.filter(isChange).map(changeKey)));

/**
 * `request` (`[{header, lines: [{index, text}]}]`, made on `wsText`, the `-w` diff) as a request over `realText`, the
 * real diff of the same sides at the same context: every real change line whose number falls in a run's span on its own
 * side (runSpans). Returns `{hunks, lines: [{kind, no, text, noNewline, hidden}]}`; `hidden` marks a line `-w` did not show
 * as a change. Refuses PARTIAL_UNSUPPORTED, STALE_DIFF, and SELECTION_UNSUPPORTED when nothing real is in the spans.
 */
export function mapIgnoreWhitespace(wsText, realText, request) {
  const ws = parsed(wsText);
  const selected = locate(ws, request);
  const real = parsed(realText);
  assertSameFile(real, selected);
  const spans = runSpans(ws, selected);
  const picked = new Set();
  real.forEach((h, hi) => h.lines.forEach((l, li) => {
    if (isChange(l) && within(l.kind === 'del' ? spans.old : spans.new, sideNo(l))) picked.add(`${hi}:${li}`);
  }));
  if (!picked.size) {
    throw new Refusal('SELECTION_UNSUPPORTED', 'the selection maps to no change in the file\'s real diff: turn Ignore whitespace off to select it');
  }
  return selectionOf(real, picked, shownChanges(ws));
}

/**
 * `mapped` (mapIgnoreWhitespace's result) plus the hidden change lines of the real change block (a maximal run of −/+
 * lines) holding a "\ No newline" line: `-w` takes `x` and `x\n` as equal, so a newline change the selection needs can
 * be one the user never saw. Never adds a line `-w` showed. Null when it adds nothing.
 */
export function withNewlineBlock(wsText, realText, mapped) {
  const shown = shownChanges(parsed(wsText));
  const real = parsed(realText);
  const picked = new Set(locate(real, mapped.hunks).map((s) => `${s.hunk}:${s.index}`));
  const before = picked.size;
  real.forEach((h, hi) => {
    for (let i = 0; i < h.lines.length;) {
      if (!isChange(h.lines[i])) { i++; continue; }
      let end = i;
      while (end < h.lines.length && isChange(h.lines[end])) end++;
      const block = h.lines.slice(i, end);
      if (block.some((l) => l.noNewline)) {
        block.forEach((l, k) => { if (!shown.has(changeKey(l))) picked.add(`${hi}:${i + k}`); });
      }
      i = end;
    }
  });
  return picked.size === before ? null : selectionOf(real, picked, shown);
}
