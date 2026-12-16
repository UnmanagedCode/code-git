import type { FileDiff, Whitespace } from '@/features/diff/api';
import { mapLines, type LineSelection, type MapAction, type MappedLine, type MappedSelection } from '@/features/workdir/api';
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
 * A line as a preview shows it: `-text` / `+text`. A hidden line differs from its pair in whitespace only, so its spaces
 * show as `·`, its tabs as `→`, and a missing final newline is said.
 */
export function previewLine(l: MappedLine): string {
  if (!l.hidden) return `${mark(l)}${l.text}`;
  return `${mark(l)}${l.text.replaceAll(' ', '·').replaceAll('\t', '→')}${l.noNewline ? '  (no newline at end of file)' : ''}`;
}

export const hiddenLines = (m: MappedSelection): MappedLine[] => m.lines.filter((l) => l.hidden);

/** "N lines" / "1 line"; "N whitespace changes" / "1 whitespace change". */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
