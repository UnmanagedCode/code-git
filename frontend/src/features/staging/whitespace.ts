import type { FileDiff, Whitespace } from '@/features/diff/api';
import { mapLines, type LineSelection, type MapAction, type MappedLine, type MappedSelection } from '@/features/workdir/api';
import { DISPLAY_MAX } from '@/lib/clip';
import type { Target } from '@/lib/endpoints';
import { selectedLines } from './selection';

// Hunk and line actions with Ignore whitespace on: the selection is mapped onto the file's real diff first
// (stage.mapLines), and the whitespace changes `-w` hid inside it are shown before they are applied.

/**
 * The request a line action sends for `req` (made on `fd`, at `context`) and the real lines it names. With whitespace
 * shown that is `req` itself, with no request made; with Ignore whitespace on (`ws === 'all'`), stage.mapLines' answer.
 * Rejects with the op's refusal (STALE_DIFF, SELECTION_UNSUPPORTED, …).
 */
export async function mapIfIgnored(t: Target, action: MapAction, fd: FileDiff, context: number | 'full', req: LineSelection[], ws: Whitespace): Promise<MappedSelection> {
  if (ws !== 'all') return { request: { path: fd.path, context, hunks: req }, lines: selectedLines(fd, req) };
  return mapLines(t, { action, path: fd.path, context, hunks: req });
}

const mark = (l: MappedLine) => (l.kind === 'del' ? '-' : '+');

/**
 * Whitespace characters on a hidden line, as visible glyphs: space, tab and CR (what `-w` ignores inside a line), and
 * form feed and vertical tab, which `-w` does not ignore but which would otherwise preview as nothing.
 */
const GLYPHS: Record<string, string> = { ' ': '·', '\t': '→', '\r': '␍', '\f': '␌', '\v': '␋' };
/** `s` with its whitespace made visible; one glyph per character, so indices are kept. */
const visibleWhitespace = (s: string): string => s.replace(/[ \t\r\f\v]/g, (c) => GLYPHS[c]);
const NO_NEWLINE = '  (no newline at end of file)';

/** Where `a` first differs from `b`; `a`'s end when there is no `b` (an unpaired line: its tail matters). */
function firstDifference(a: string, b: string | undefined): number {
  if (b === undefined) return a.length;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/** `s` cut to at most `room` characters around index `at`, with an ellipsis on each cut side, never splitting a surrogate pair. */
function windowAround(s: string, at: number, room: number): string {
  if (s.length <= room) return s;
  const width = room - 2;
  let start = Math.max(0, Math.min(at - Math.floor(width / 2), s.length - width));
  let end = start + width;
  if (start > 0 && /[\uDC00-\uDFFF]/.test(s[start])) start++;
  if (end < s.length && /[\uD800-\uDBFF]/.test(s[end - 1])) end--;
  return `${start > 0 ? '…' : ''}${s.slice(start, end)}${end < s.length ? '…' : ''}`;
}

/**
 * `lines` as a preview shows them: `-text` / `+text`. A hidden line differs from its pair in whitespace only, so its
 * whitespace is made visible (visibleWhitespace), a missing final newline is said, and a line too long to show whole is
 * cut to a window around where it differs from its pair (the k-th hidden removed line pairs with the k-th hidden added
 * one; an unpaired one shows its tail), so the difference stays on screen. Every line fits DISPLAY_MAX.
 */
export function previewLines(lines: MappedLine[]): string[] {
  const dels = lines.filter((l) => l.hidden && l.kind === 'del');
  const adds = lines.filter((l) => l.hidden && l.kind === 'add');
  const pairOf = new Map<MappedLine, MappedLine>();
  dels.forEach((d, i) => { if (adds[i]) { pairOf.set(d, adds[i]); pairOf.set(adds[i], d); } });
  return lines.map((l) => {
    if (!l.hidden) return `${mark(l)}${l.text}`;
    const tail = l.noNewline ? NO_NEWLINE : '';
    const text = visibleWhitespace(l.text);
    return `${mark(l)}${windowAround(text, firstDifference(l.text, pairOf.get(l)?.text), DISPLAY_MAX - 1 - tail.length)}${tail}`;
  });
}

export const hiddenLines = (m: MappedSelection): MappedLine[] => m.lines.filter((l) => l.hidden);

/** "N lines" / "1 line"; "N whitespace changes" / "1 whitespace change". */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
