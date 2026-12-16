import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, expect, test } from 'vitest';
import { openDiff } from '@/features/diff/openDiff';
import { Shell } from '@/shell/Shell';
import { setPrefs, setSelection } from '@/state/diff';
import { lineSelectionStore } from '@/state/lineSelection';
import { dispatchTabs, tabKey } from '@/state/tabs';
import { dfile, fdiff, hunk } from '@/test/diffFixtures';
import { workdirWorld, type WorkdirWorld } from '@/test/workdirWorld';

// The line stash's entry points in the diff (C4's line staging controls): offered for an unstaged file with nothing staged.

afterEach(() => { toast.dismiss(); });

const APP = { project: 'app', worktree: null };
const H1 = '@@ -1,3 +1,3 @@ fn';
const H2 = '@@ -10,2 +10,2 @@';
const FD = fdiff([hunk(1, 1, [' a', '-foo(bar)', '+foo(baz)', ' b'], 'fn'), hunk(10, 10, ['-x', '+y', ' z'])]);
const M = dfile({ path: 'src/a.ts' });
const diff = () => screen.getByRole('region', { name: 'Diff' });
const btn = (name: string) => within(diff()).getByRole('button', { name });

async function show(kind: 'unstaged' | 'staged', w: WorkdirWorld) {
  const world = workdirWorld({ fileDiffs: { [M.path]: FD }, answers: { 'stash.pushLines': { oid: 'c'.repeat(40), selector: 'stash@{0}' } }, ...w });
  render(<Shell />);
  act(() => dispatchTabs({ type: 'open', tab: APP }));
  await screen.findByRole('button', { name: 'Stash changes…' });
  act(() => openDiff(APP, { kind }, { path: M.path }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: /^Select (added|removed) line/ }).length).toBeGreaterThan(0));
  return world;
}

test('an unstaged file with nothing staged: "Stash hunk…" on each header and "Stash lines…" in the selection bar', async () => {
  await show('unstaged', { unstaged: [M], staged: [] });
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })).toHaveLength(2));
  await userEvent.click(btn('Select added line 2'));
  expect(btn('Stash lines…')).toBeTruthy();
});

test('an unstaged file that also has staged changes offers neither', async () => {
  await show('unstaged', { unstaged: [M], staged: [M] });
  expect(within(diff()).queryAllByRole('button', { name: 'Stash hunk…' })).toEqual([]);
  await userEvent.click(btn('Select added line 2'));
  expect(within(diff()).queryByRole('button', { name: 'Stash lines…' })).toBeNull();
});

test('a staged diff offers no stash buttons', async () => {
  await show('staged', { unstaged: [], staged: [M] });
  expect(within(diff()).queryAllByRole('button', { name: 'Stash hunk…' })).toEqual([]);
  await userEvent.click(btn('Select added line 2'));
  expect(within(diff()).queryByRole('button', { name: 'Stash lines…' })).toBeNull();
});

test('Stash lines… sends C4\'s request shape to stash.pushLines and clears the selection on success', async () => {
  const w = await show('unstaged', { unstaged: [M], staged: [] });
  await userEvent.click(btn('Select added line 2'));
  await userEvent.click(btn('Select removed line 10'));
  await userEvent.click(btn('Stash lines…'));
  const d = await screen.findByRole('dialog', { name: 'Stash changes' });
  expect(within(d).getByText('2 lines of src/a.ts')).toBeTruthy();
  await userEvent.click(within(d).getByRole('button', { name: 'Stash' }));
  await waitFor(() => expect(w.posts('stash.pushLines')).toEqual([{
    path: 'src/a.ts', context: 3,
    hunks: [{ header: H1, lines: [{ index: 2, text: 'foo(baz)' }] }, { header: H2, lines: [{ index: 0, text: 'x' }] }],
  }]));
  await waitFor(() => expect(lineSelectionStore.get().get(tabKey(APP))?.keys.size ?? 0).toBe(0));
  expect(w.posts('stage.stageLines')).toEqual([]);
});

test('Stash hunk… sends the whole hunk', async () => {
  const w = await show('unstaged', { unstaged: [M], staged: [] });
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })[1]);
  const d = await screen.findByRole('dialog', { name: 'Stash changes' });
  expect(within(d).getByText('2 lines of src/a.ts')).toBeTruthy();
  await userEvent.click(within(d).getByRole('button', { name: 'Stash' }));
  await waitFor(() => expect(w.posts('stash.pushLines')).toEqual([
    { path: 'src/a.ts', context: 3, hunks: [{ header: H2, lines: [{ index: 0, text: 'x' }, { index: 1, text: 'y' }] }] },
  ]));
});

const mapped = (hidden: boolean) => ({
  request: { path: 'src/a.ts', context: 3, hunks: [{ header: '@@ -9,3 +9,3 @@', lines: [0, 1, 2].map((index) => ({ index, text: `real${index}` })) }] },
  lines: [
    { kind: 'del', no: 9, text: '\tw', noNewline: false, hidden },
    { kind: 'del', no: 10, text: 'x', noNewline: false, hidden: false },
    { kind: 'add', no: 10, text: 'y', noNewline: false, hidden: false },
  ],
});

// Invariant: under Ignore whitespace, Stash hunk… maps the hunk with action stash, the dialog counts the mapped real
// lines and notes the hidden ones (only when there are some), and Stash sends the mapped request plus the message.
test.each([true, false])('Ignore whitespace (hidden lines: %s): Stash hunk… maps first, notes hidden lines, stashes the mapped request', async (hidden) => {
  const w = await show('unstaged', { unstaged: [M], staged: [], answers: { 'stash.pushLines': { oid: 'c'.repeat(40), selector: 'stash@{0}' }, 'stage.mapLines': mapped(hidden) } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })).toHaveLength(2));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })[1]);
  const d = await screen.findByRole('dialog', { name: 'Stash changes' });
  expect(w.posts('stage.mapLines')).toEqual([{ action: 'stash', path: 'src/a.ts', context: 3, hunks: [{ header: H2, lines: [{ index: 0, text: 'x' }, { index: 1, text: 'y' }] }] }]);
  expect(within(d).getByText('3 lines of src/a.ts')).toBeTruthy();
  const note = within(d).queryByRole('note');
  if (hidden) {
    expect(note?.textContent).toMatch(/\b1 whitespace change\b/);
    expect(within(note!).getByLabelText('Hidden whitespace changes').textContent).toBe('-→w');
  } else {
    expect(note).toBeNull();
  }
  await userEvent.type(within(d).getByRole('textbox', { name: 'Stash message' }), 'ws');
  await userEvent.click(within(d).getByRole('button', { name: 'Stash' }));
  await waitFor(() => expect(w.posts('stash.pushLines')).toEqual([{ ...mapped(hidden).request, message: 'ws' }]));
});

function held<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const flush = () => act(() => new Promise<void>((r) => { setTimeout(r, 20); }));
const N = dfile({ path: 'src/b.ts' });

// Invariant: a stash mapping that comes back late never retargets a stash dialog opened meanwhile, and opens none after
// the view moved to another file.
test('a late stash mapping leaves a stash dialog opened meanwhile as it is', async () => {
  const m = held<unknown>();
  const w = await show('unstaged', { unstaged: [M], staged: [], answers: { 'stash.pushLines': { oid: 'c'.repeat(40), selector: 'stash@{0}' }, 'stage.mapLines': () => m.promise } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })).toHaveLength(2));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })[1]);
  await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(1));
  await userEvent.click(screen.getByRole('button', { name: 'Stash changes…' }));
  const d = await screen.findByRole('dialog', { name: 'Stash changes' });
  m.resolve(mapped(true));
  await flush();
  expect(within(d).getByRole('radiogroup', { name: 'What to stash' })).toBeTruthy();
  expect(within(d).queryByRole('note')).toBeNull();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
});

test('a stash mapping that comes back after a file switch opens no dialog', async () => {
  const m = held<unknown>();
  const w = await show('unstaged', { unstaged: [M, N], staged: [], fileDiffs: { [M.path]: FD, [N.path]: FD }, answers: { 'stage.mapLines': () => m.promise } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })).toHaveLength(2));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })[1]);
  await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(1));
  act(() => setSelection(APP, [N.path], N.path));
  await waitFor(() => expect(within(diff()).getByLabelText('Viewed file').textContent).toContain(N.path));
  m.resolve(mapped(true));
  await flush();
  expect(screen.queryByRole('dialog')).toBeNull();
});

// Invariant: one modal at a time. A late stage mapping opens nothing and writes nothing while the stash dialog is
// open, hidden lines or not; a late stash mapping opens no stash dialog while a confirmation (Discard all…) is open.
test.each([false, true])('a late stage mapping (hidden lines: %s) leaves a stash dialog opened meanwhile alone and writes nothing', async (hidden) => {
  const m = held<unknown>();
  const w = await show('unstaged', { unstaged: [M], staged: [], answers: { 'stage.mapLines': () => m.promise } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })).toHaveLength(2));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[1]);
  await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(1));
  await userEvent.click(screen.getByRole('button', { name: 'Stash changes…' }));
  const d = await screen.findByRole('dialog', { name: 'Stash changes' });
  m.resolve(mapped(hidden));
  await flush();
  expect(screen.getAllByRole('dialog')).toEqual([d]);
  expect(w.posts('stage.stageLines')).toEqual([]);
});

test('a late stash mapping opens no stash dialog while a Discard all… confirmation is open', async () => {
  const m = held<unknown>();
  const w = await show('unstaged', { unstaged: [M], staged: [], answers: { 'stage.mapLines': () => m.promise } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })).toHaveLength(2));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stash hunk…' })[1]);
  await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(1));
  await userEvent.click(screen.getByRole('button', { name: 'Discard all…' }));
  const d = await screen.findByRole('dialog');
  m.resolve(mapped(true));
  await flush();
  expect(screen.getAllByRole('dialog')).toEqual([d]);
  expect(screen.queryByRole('dialog', { name: 'Stash changes' })).toBeNull();
});

test('the Changes panel\'s "Stash changes…" is disabled with no changes', async () => {
  workdirWorld({ unstaged: [], staged: [] });
  render(<Shell />);
  act(() => dispatchTabs({ type: 'open', tab: APP }));
  const b = await screen.findByRole('button', { name: 'Stash changes…' });
  await waitFor(() => expect(b.hasAttribute('disabled')).toBe(true));
});
