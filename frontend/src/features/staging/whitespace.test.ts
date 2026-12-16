import { expect, test } from 'vitest';
import type { MappedLine } from '@/features/workdir/api';
import { DISPLAY_MAX } from '@/lib/clip';
import { previewLines } from './whitespace';

const line = (kind: 'add' | 'del', text: string, hidden = true, noNewline = false): MappedLine => ({ kind, no: 1, text, noNewline, hidden });

// Invariant: each whitespace character on a hidden line (space, tab, CR, form feed, vertical tab) shows as its own
// glyph, so a pair that differs only in it never previews identically.
test.each([[' ', '·'], ['\t', '→'], ['\r', '␍'], ['\f', '␌'], ['\v', '␋']])('whitespace on a hidden line: a b → b%j pair previews differently, the character as %s', (c, glyph) => {
  const [del, add] = previewLines([line('del', 'b'), line('add', `b${c}`)]);
  expect(del).not.toBe(add);
  expect(add).toBe(`+b${glyph}`);
});

test('a shown line is previewed as is; a hidden one without its pair shows its missing final newline', () => {
  expect(previewLines([line('del', 'a b', false), line('add', 'x y', true, true)])).toEqual(['-a b', '+x·y  (no newline at end of file)']);
});

// Invariant: a hidden line too long to show whole is cut to a window around where it differs from its pair, so the two
// previews still differ, both fit DISPLAY_MAX, and the changed whitespace is on screen; leading, middle and trailing.
test.each([
  ['leading', (s: string) => `  ${s}`, (s: string) => `\t${s}`, '→'],
  ['middle', (s: string) => `${s.slice(0, 2500)} ${s.slice(2500)}`, (s: string) => `${s.slice(0, 2500)}\t${s.slice(2500)}`, '→'],
  ['trailing', (s: string) => s, (s: string) => `${s}\r`, '␍'],
])('a %s whitespace change past the display cap stays visible', (_where, old, now, glyph) => {
  const long = 'x'.repeat(3000);
  const [del, add] = previewLines([line('del', old(long)), line('add', now(long))]);
  expect(del.length).toBeLessThanOrEqual(DISPLAY_MAX);
  expect(add.length).toBeLessThanOrEqual(DISPLAY_MAX);
  expect(del).not.toBe(add);
  expect(add).toContain(glyph);
});
