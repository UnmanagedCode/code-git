import { expect, test } from 'vitest';
import { holdLines, linesBusyStore } from './linesBusy';

// Invariant: the count per target never leaks or goes negative: it is removed when it reaches zero, a release with
// nothing held leaves no entry, and other targets are untouched.
test('holdLines counts per target and removes a target at zero', () => {
  holdLines('a', 1);
  holdLines('a', 1);
  holdLines('b', 1);
  expect([...linesBusyStore.get()]).toEqual([['a', 2], ['b', 1]]);
  holdLines('a', -1);
  expect(linesBusyStore.get().get('a')).toBe(1);
  holdLines('a', -1);
  holdLines('c', -1);
  expect([...linesBusyStore.get()]).toEqual([['b', 1]]);
});
