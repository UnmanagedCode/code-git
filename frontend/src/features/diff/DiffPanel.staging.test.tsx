import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test } from 'vitest';
import { HISTORY_PANEL_ID } from '@/features/history/open';
import { lineTargetOf } from '@/features/staging/target';
import { Shell } from '@/shell/Shell';
import { contextFor, diffStore, fileKey, prefsStore, setPrefs, setSelection, whitespaceFor } from '@/state/diff';
import { linesBusyStore } from '@/state/linesBusy';
import { showPanel } from '@/state/shownPanel';
import { dispatchTabs, tabKey } from '@/state/tabs';
import { dfile, fdiff, filesResult, hunk, OID } from '@/test/diffFixtures';
import { json } from '@/test/fixtures';
import { workdirWorld, type WorkdirWorld } from '@/test/workdirWorld';
import type { DiffFile, DiffSource } from './api';
import { closeDiff, openDiff } from './openDiff';

const APP = { project: 'app', worktree: null };
const H1 = '@@ -1,3 +1,3 @@ fn';
const H2 = '@@ -10,2 +10,2 @@';
const FD = fdiff([hunk(1, 1, [' a', '-foo(bar)', '+foo(baz)', ' b'], 'fn'), hunk(10, 10, ['-x', '+y', ' z'])]);
const M = dfile({ path: 'src/a.ts' });

async function show(source: DiffSource, file: DiffFile = M, w: WorkdirWorld = {}) {
  const world = workdirWorld({ unstaged: [file], staged: [file], fileDiffs: { [file.path]: FD }, ...w });
  render(<Shell />);
  act(() => dispatchTabs({ type: 'open', tab: APP }));
  act(() => openDiff(APP, source, { path: file.path }));
  await rendered();
  return world;
}
/** The viewed file's rows are on screen. */
const rendered = () => waitFor(() => expect(diff().querySelectorAll('[data-diff-body] [data-row], [data-diff-body] [data-side]').length).toBeGreaterThan(0));
const diff = () => screen.getByRole('region', { name: 'Diff' });
const slot = () => document.querySelector<HTMLElement>('[data-slot-name=right]')!;
const toggles = () => within(diff()).queryAllByRole('button', { name: /^Select (added|removed) line/ });
const btn = (name: string | RegExp) => within(diff()).getByRole('button', { name });

test('an unstaged M file: Stage hunk / Discard hunk… on each header, a toggle on each add/del line only', async () => {
  await show({ kind: 'unstaged' });
  expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })).toHaveLength(2);
  expect(within(diff()).getAllByRole('button', { name: 'Discard hunk…' })).toHaveLength(2);
  expect(within(diff()).queryByRole('button', { name: 'Unstage hunk' })).toBeNull();
  expect(toggles().map((b) => b.getAttribute('aria-label'))).toEqual(['Select removed line 2', 'Select added line 2', 'Select removed line 10', 'Select added line 10']);
});

test('Stage hunk sends the whole hunk: its header and every add/del line with its exact text', async () => {
  const w = await show({ kind: 'unstaged' });
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[1]);
  await waitFor(() => expect(w.posts('stage.stageLines')).toEqual([
    { path: 'src/a.ts', context: 3, hunks: [{ header: H2, lines: [{ index: 0, text: 'x' }, { index: 1, text: 'y' }] }] },
  ]));
  // Whitespace shown: the selection is the request, nothing is mapped.
  expect(w.posts('stage.mapLines')).toEqual([]);
});

test('line clicks and a shift-click range build the exact request; Stage lines sends it and clears the selection', async () => {
  const w = await show({ kind: 'unstaged' });
  await userEvent.click(btn('Select added line 2'));
  expect(btn('Select added line 2').getAttribute('aria-pressed')).toBe('true');
  expect(within(diff()).getByRole('toolbar', { name: 'Line selection' }).textContent).toContain('1 line selected');
  const user = userEvent.setup();
  await user.keyboard('{Shift>}');
  await user.click(btn('Select removed line 10'));
  await user.keyboard('{/Shift}');
  expect(within(diff()).getByRole('toolbar', { name: 'Line selection' }).textContent).toContain('2 lines selected');
  await userEvent.click(btn('Stage lines'));
  await waitFor(() => expect(w.posts('stage.stageLines')).toEqual([{
    path: 'src/a.ts', context: 3,
    hunks: [{ header: H1, lines: [{ index: 2, text: 'foo(baz)' }] }, { header: H2, lines: [{ index: 0, text: 'x' }] }],
  }]));
  await waitFor(() => expect(within(diff()).queryByRole('toolbar', { name: 'Line selection' })).toBeNull());
});

test('a second click unselects; Clear empties the selection', async () => {
  await show({ kind: 'unstaged' });
  await userEvent.click(btn('Select removed line 2'));
  await userEvent.click(btn('Select removed line 2'));
  expect(within(diff()).queryByRole('toolbar', { name: 'Line selection' })).toBeNull();
  await userEvent.click(btn('Select removed line 2'));
  await userEvent.click(btn('Clear'));
  expect(btn('Select removed line 2').getAttribute('aria-pressed')).toBe('false');
});

test('Discard lines asks first, previewing the lines; nothing is sent on Cancel; Confirm sends discardLines', async () => {
  const w = await show({ kind: 'unstaged' });
  await userEvent.click(btn('Select removed line 2'));
  await userEvent.click(btn('Select added line 2'));
  await userEvent.click(btn('Discard lines…'));
  const d = screen.getByRole('dialog');
  expect(within(d).getByLabelText('Lines').textContent).toBe('-foo(bar)\n+foo(baz)');
  expect(within(d).getByText('This cannot be undone.')).toBeTruthy();
  await userEvent.click(within(d).getByRole('button', { name: 'Cancel' }));
  expect(w.posts('stage.discardLines')).toEqual([]);
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Discard hunk…' })[0]);
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard lines' }));
  await waitFor(() => expect(w.posts('stage.discardLines')).toEqual([
    { path: 'src/a.ts', context: 3, hunks: [{ header: H1, lines: [{ index: 1, text: 'foo(bar)' }, { index: 2, text: 'foo(baz)' }] }] },
  ]));
});

test('a staged diff offers Unstage hunk and Unstage lines only', async () => {
  const w = await show({ kind: 'staged' });
  expect(within(diff()).queryByRole('button', { name: 'Stage hunk' })).toBeNull();
  await userEvent.click(btn('Select added line 10'));
  expect(within(diff()).queryByRole('button', { name: 'Stage lines' })).toBeNull();
  await userEvent.click(btn('Unstage lines'));
  await waitFor(() => expect(w.posts('stage.unstageLines')).toEqual([{ path: 'src/a.ts', context: 3, hunks: [{ header: H2, lines: [{ index: 1, text: 'y' }] }] }]));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Unstage hunk' })[0]);
  await waitFor(() => expect(w.posts('stage.unstageLines')).toHaveLength(2));
});

// Invariant: Hunk scope in Split layout keeps the hunk buttons: Stage hunk on a header stages exactly that hunk, at the
// chosen context.
test('Hunk+Split offers Stage hunk per header and posts stage.stageLines with context 3 for that hunk', async () => {
  const w = await show({ kind: 'unstaged' });
  act(() => setPrefs({ layout: 'split' }));
  await waitFor(() => expect(diff().querySelector('[data-view=split]')).toBeTruthy());
  expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })).toHaveLength(2);
  expect(toggles()).toHaveLength(4);
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[1]);
  await waitFor(() => expect(w.posts('stage.stageLines')).toEqual([
    { path: 'src/a.ts', context: 3, hunks: [{ header: H2, lines: [{ index: 0, text: 'x' }, { index: 1, text: 'y' }] }] },
  ]));
});

// Invariant: Full scope, in either layout, offers line toggles but no hunk buttons, and selects lines against the
// whole-file context.
test.each(['split', 'inline'] as const)('Full scope (%s) offers no hunk buttons and selects lines against the whole-file context', async (layout) => {
  const w = await show({ kind: 'unstaged' });
  act(() => setPrefs({ scope: 'full', layout }));
  await waitFor(() => expect(diff().querySelector(`[data-view=${layout === 'split' ? 'split' : 'unified'}]`)).toBeTruthy());
  await waitFor(() => expect(toggles().length).toBe(4));
  expect(within(diff()).queryByRole('button', { name: 'Stage hunk' })).toBeNull();
  await userEvent.click(btn('Select added line 10'));
  await userEvent.click(btn('Stage lines'));
  await waitFor(() => expect(w.posts('stage.stageLines')).toEqual([{ path: 'src/a.ts', context: 'full', hunks: [{ header: H2, lines: [{ index: 1, text: 'y' }] }] }]));
});

// Invariant: with Ignore whitespace on, every scope/layout combination offers the gutter toggles and the selection bar,
// and Hunk scope its hunk buttons (Full scope none, as with whitespace shown).
test('with Ignore whitespace on, every combination offers staging affordances', async () => {
  await show({ kind: 'unstaged' });
  act(() => setPrefs({ ignoreWhitespace: true }));
  for (const scope of ['hunk', 'full'] as const) {
    for (const layout of ['inline', 'split'] as const) {
      act(() => setPrefs({ scope, layout }));
      await rendered();
      await waitFor(() => expect(toggles()).toHaveLength(4));
      expect(within(diff()).queryAllByRole('button', { name: 'Stage hunk' })).toHaveLength(scope === 'hunk' ? 2 : 0);
      await userEvent.click(btn('Select added line 2'));
      expect(within(diff()).getByRole('toolbar', { name: 'Line selection' })).toBeTruthy();
      await userEvent.click(btn('Clear'));
    }
  }
});

const REAL_H = '@@ -1,4 +1,4 @@ fn';
const mapped = (hidden: boolean) => ({
  request: { path: 'src/a.ts', context: 3, hunks: [{ header: REAL_H, lines: [0, 1, 2, 3].map((index) => ({ index, text: `real${index}` })) }] },
  lines: [
    { kind: 'del', no: 1, text: ' \ta', noNewline: false, hidden },
    { kind: 'del', no: 2, text: 'foo(bar)', noNewline: false, hidden: false },
    { kind: 'add', no: 1, text: '  a', noNewline: true, hidden },
    { kind: 'add', no: 2, text: 'foo(baz)', noNewline: false, hidden: false },
  ],
});
const H1_ALL = { header: H1, lines: [{ index: 1, text: 'foo(bar)' }, { index: 2, text: 'foo(baz)' }] };

// Invariant: under Ignore whitespace, Stage hunk maps the shown hunk first and sends the mapped request unchanged;
// nothing hidden means no dialog.
test('Ignore whitespace: Stage hunk posts stage.mapLines for the shown hunk, then stage.stageLines with the mapped request, no dialog', async () => {
  const w = await show({ kind: 'unstaged' }, M, { answers: { 'stage.mapLines': mapped(false) } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })).toHaveLength(2));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  await waitFor(() => expect(w.posts('stage.stageLines')).toEqual([mapped(false).request]));
  expect(w.posts('stage.mapLines')).toEqual([{ action: 'stage', path: 'src/a.ts', context: 3, hunks: [H1_ALL] }]);
  expect(screen.queryByRole('dialog')).toBeNull();
});

// Invariant: hidden whitespace changes are applied only after the user confirms a dialog that counts and lists them,
// whitespace made visible; Cancel sends no write.
test('Ignore whitespace: hidden lines ask first, listing them with visible whitespace; Cancel sends nothing, Confirm stages', async () => {
  const w = await show({ kind: 'unstaged' }, M, { answers: { 'stage.mapLines': mapped(true) } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })).toHaveLength(2));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  let d = await screen.findByRole('dialog');
  expect(within(d).getByRole('heading').textContent).toMatch(/\b2 hidden\b/);
  expect(within(d).getByLabelText('Lines').textContent).toBe('-·→a\n+··a  (no newline at end of file)');
  await userEvent.click(within(d).getByRole('button', { name: 'Cancel' }));
  expect(w.posts('stage.stageLines')).toEqual([]);
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  d = await screen.findByRole('dialog');
  expect(within(d).getByRole('heading').textContent).toContain('src/a.ts');
  await userEvent.click(within(d).getByRole('button', { name: 'Stage with whitespace' }));
  await waitFor(() => expect(w.posts('stage.stageLines')).toEqual([mapped(true).request]));
});

test('Ignore whitespace: Unstage lines on a staged diff maps with action unstage', async () => {
  const w = await show({ kind: 'staged' }, M, { answers: { 'stage.mapLines': mapped(false) } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(toggles()).toHaveLength(4));
  await userEvent.click(btn('Select added line 10'));
  await userEvent.click(btn('Unstage lines'));
  await waitFor(() => expect(w.posts('stage.unstageLines')).toEqual([mapped(false).request]));
  expect(w.posts('stage.mapLines')).toEqual([{ action: 'unstage', path: 'src/a.ts', context: 3, hunks: [{ header: H2, lines: [{ index: 1, text: 'y' }] }] }]);
});

// Invariant: a discard under Ignore whitespace asks once, previewing the real lines it removes (hidden ones with visible
// whitespace), and sends the mapped request.
test('Ignore whitespace: Discard hunk… opens one dialog previewing the mapped real lines; Confirm sends the mapped request', async () => {
  const w = await show({ kind: 'unstaged' }, M, { answers: { 'stage.mapLines': mapped(true) } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Discard hunk…' })).toHaveLength(2));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Discard hunk…' })[0]);
  const d = await screen.findByRole('dialog');
  expect(within(d).getByLabelText('Lines').textContent).toBe('-·→a\n-foo(bar)\n+··a  (no newline at end of file)\n+foo(baz)');
  expect(w.posts('stage.mapLines')).toEqual([{ action: 'discard', path: 'src/a.ts', context: 3, hunks: [H1_ALL] }]);
  await userEvent.click(within(d).getByRole('button', { name: 'Discard lines' }));
  await waitFor(() => expect(w.posts('stage.discardLines')).toEqual([mapped(true).request]));
  expect(screen.queryAllByRole('dialog')).toEqual([]);
});

test('Ignore whitespace: a stage.mapLines refusal is shown in the diff header and nothing is written', async () => {
  const w = await show({ kind: 'unstaged' }, M, { answers: { 'stage.mapLines': json({ error: 'the file changed since its diff was shown', code: 'STALE_DIFF' }, 409) } });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })).toHaveLength(2));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  expect((await within(diff()).findByRole('alert')).textContent).toBe('Could not stage the selection: the file changed since its diff was shown');
  expect(w.posts('stage.stageLines')).toEqual([]);
});

const N = dfile({ path: 'src/b.ts' });
function held<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
/** Lets a settled request's continuations run (fetch, JSON, the action's checks). */
const flush = () => act(() => new Promise<void>((r) => { setTimeout(r, 20); }));
const view = async (path: string) => {
  act(() => setSelection(APP, [path], path));
  await waitFor(() => expect(within(diff()).getByLabelText('Viewed file').textContent).toContain(path));
  await waitFor(() => expect(toggles()).toHaveLength(4));
};
async function showTwo(answers: WorkdirWorld['answers']) {
  const w = await show({ kind: 'unstaged' }, M, { unstaged: [M, N], staged: [], fileDiffs: { [M.path]: FD, [N.path]: { ...FD, path: N.path } }, answers });
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })).toHaveLength(2));
  return w;
}

// Invariant: a mapping that comes back after the view moved on (another file, Ignore whitespace flipped) opens no
// confirmation and writes nothing.
test.each([
  ['another file is viewed', () => view(N.path)],
  ['Ignore whitespace is turned off', async () => { act(() => setPrefs({ ignoreWhitespace: false })); await rendered(); }],
])('a stale mapping (%s) opens no confirmation and writes nothing', async (_n, move) => {
  const m = held<unknown>();
  const w = await showTwo({ 'stage.mapLines': () => m.promise });
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(1));
  await move();
  m.resolve(mapped(true));
  await flush();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(w.posts('stage.stageLines')).toEqual([]);
});

// Invariant: a pending action keeps busy only the file it was started on: another file's buttons stay usable, and
// back on the first file the result still applies.
test('a pending mapping blocks only its own file\'s buttons', async () => {
  const m = held<unknown>();
  const w = await showTwo({ 'stage.mapLines': () => m.promise });
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0].hasAttribute('disabled')).toBe(true));
  await view(N.path);
  expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' }).map((b) => b.hasAttribute('disabled'))).toEqual([false, false]);
  await view(M.path);
  expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0].hasAttribute('disabled')).toBe(true);
  m.resolve(mapped(false));
  await waitFor(() => expect(w.posts('stage.stageLines')).toEqual([mapped(false).request]));
});

// Invariant: a mapping that comes back after a file switch neither writes nor clears the selection the user made on
// the newly viewed file (a write's list reload would drop it too).
test('a stale mapping keeps the newer selection on the other file', async () => {
  const m = held<unknown>();
  const w = await showTwo({ 'stage.mapLines': () => m.promise });
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(1));
  await view(N.path);
  await userEvent.click(btn('Select added line 2'));
  m.resolve(mapped(false));
  await flush();
  expect(w.posts('stage.stageLines')).toEqual([]);
  expect(btn('Select added line 2').getAttribute('aria-pressed')).toBe('true');
  expect(within(diff()).getByRole('toolbar', { name: 'Line selection' }).textContent).toContain('1 line selected');
});

const reopen = (kind: 'unstaged' | 'staged') => act(() => openDiff(APP, { kind }, { path: M.path }));
// Invariant: a mapping belongs to the diff it was started on. Once that diff is replaced (closed and reopened on the
// same file, reopened as the staged diff, its tab closed and reopened) or hidden behind another centre panel, its
// result opens no dialog and writes nothing, hidden lines or not. Ignore whitespace is on from the start, so the new
// diff's list generation is the old one's.
describe.each([false, true])('a mapping whose diff was replaced (hidden lines: %s)', (hidden) => {
  test.each([
    ['closed and reopened on the same file', () => { act(() => closeDiff(APP)); reopen('unstaged'); }],
    ['closed and reopened as the staged diff', () => { act(() => closeDiff(APP)); reopen('staged'); }],
    ['its tab closed and reopened', () => {
      act(() => dispatchTabs({ type: 'close', index: 0 }));
      act(() => dispatchTabs({ type: 'open', tab: APP }));
      reopen('unstaged');
    }],
  ])('%s: no dialog, no write', async (_n, replace) => {
    const m = held<unknown>();
    act(() => setPrefs({ ignoreWhitespace: true }));
    const w = await show({ kind: 'unstaged' }, M, { answers: { 'stage.mapLines': () => m.promise } });
    await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
    await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(1));
    replace();
    await rendered();
    await waitFor(() => expect(toggles()).toHaveLength(4));
    m.resolve(mapped(hidden));
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(w.posts('stage.stageLines')).toEqual([]);
    expect(w.posts('stage.unstageLines')).toEqual([]);
  });

  test('another centre panel shown in its place: no dialog, no write', async () => {
    const m = held<unknown>();
    const w = await showTwo({ 'stage.mapLines': () => m.promise });
    await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
    await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(1));
    act(() => showPanel(APP, HISTORY_PANEL_ID));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Diff' })).toBeNull());
    m.resolve(mapped(hidden));
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(w.posts('stage.stageLines')).toEqual([]);
  });
});

// Invariant: with actions in flight on two files at once, each file's buttons stay busy until its own mapping
// settles, whichever file is viewed in between.
test('overlapping actions on two files: each stays busy until its own mapping settles', async () => {
  const a = held<unknown>();
  const b = held<unknown>();
  const w = await showTwo({ 'stage.mapLines': (p: { path: string }) => (p.path === M.path ? a.promise : b.promise) });
  const busy = () => within(diff()).getAllByRole('button', { name: 'Stage hunk' }).map((x) => x.hasAttribute('disabled'));
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  await view(N.path);
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(2));
  await view(M.path);
  expect(busy()).toEqual([true, true]);
  b.resolve(mapped(false));
  await flush();
  expect(busy()).toEqual([true, true]);
  await view(N.path);
  expect(busy()).toEqual([false, false]);
  a.resolve(mapped(false));
  await flush();
  await view(M.path);
  expect(busy()).toEqual([false, false]);
  // Both results came back for a file no longer viewed: neither wrote.
  expect(w.posts('stage.stageLines')).toEqual([]);
});

/** Clicks Stage hunk on src/a.ts, switches to another tab and back while its mapping is held; resolves it. */
async function stageAcrossTabSwitch(w: ReturnType<typeof workdirWorld>, m: ReturnType<typeof held<unknown>>) {
  const stage = () => within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0];
  await userEvent.click(stage());
  await waitFor(() => expect(w.posts('stage.mapLines')).toHaveLength(1));
  act(() => dispatchTabs({ type: 'open', tab: { project: 'other', worktree: null } }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Diff' })).toBeNull());
  act(() => dispatchTabs({ type: 'activateIndex', index: 0 }));
  await rendered();
  expect(stage().hasAttribute('disabled')).toBe(true);
  m.resolve(mapped(false));
  await waitFor(() => expect(w.posts('stage.stageLines')).toEqual([mapped(false).request]));
  await waitFor(() => expect(stage().hasAttribute('disabled')).toBe(false));
  await flush();
  expect(w.posts('stage.mapLines')).toHaveLength(1);
  expect(w.posts('stage.stageLines')).toHaveLength(1);
}

/**
 * The target DiffView computes from the current state, as on its render: the viewed file's key only once the list
 * holds it. Read inside the act that opens the diff, it is the first render's target.
 */
function renderedTarget(): string {
  const s = diffStore.get().get(tabKey(APP))!;
  const file = s.list.result?.files.find((f) => f.path === s.viewed);
  const p = prefsStore.get();
  return lineTargetOf(APP, s, file ? fileKey(file.path, contextFor(p), whitespaceFor(p)) : null);
}

// Invariant: an action's busy state outlives the diff view's remount on a tab switch: back on the tab, the file stays
// busy until its own mapping settles, and only one write is posted. Here the view's very first render already has the
// target the action is recorded under (Ignore whitespace on before the diff opens, as a persisted pref, and the list
// preloaded, as features/diff/commands.ts opens it), so a release keyed to the token the view mounted with would hit
// the live one; the test checks that premise.
test('a pending mapping keeps its file busy across a tab switch and back; one write (mounted with the action\'s target)', async () => {
  const m = held<unknown>();
  act(() => setPrefs({ ignoreWhitespace: true }));
  const w = workdirWorld({
    unstaged: [M, N], staged: [], fileDiffs: { [M.path]: FD, [N.path]: { ...FD, path: N.path } }, answers: { 'stage.mapLines': () => m.promise },
  });
  render(<Shell />);
  act(() => dispatchTabs({ type: 'open', tab: APP }));
  let mounted = '';
  act(() => {
    openDiff(APP, { kind: 'unstaged' }, { path: M.path, preloaded: filesResult([M, N], { pair: { old: { type: 'index' }, new: { type: 'worktree' } }, commit: null }) });
    mounted = renderedTarget();
  });
  expect(mounted).toContain(fileKey(M.path, 3, 'all'));
  await rendered();
  await waitFor(() => expect(within(diff()).getAllByRole('button', { name: 'Stage hunk' })).toHaveLength(2));
  const recorded: string[] = [];
  const stop = linesBusyStore.subscribe(() => { for (const k of linesBusyStore.get().keys()) if (!recorded.includes(k)) recorded.push(k); });
  try {
    await stageAcrossTabSwitch(w, m);
  } finally {
    stop();
  }
  expect(recorded).toEqual([mounted]);
});

// Invariant: the same holds when Ignore whitespace is turned on after the diff opened (the list reloads, and the
// target the action is recorded under is not the one the view mounted with).
test('a pending mapping keeps its file busy across a tab switch and back; one write (Ignore whitespace turned on after)', async () => {
  const m = held<unknown>();
  const w = await showTwo({ 'stage.mapLines': () => m.promise });
  await stageAcrossTabSwitch(w, m);
});

// Invariant: a line selection belongs to the diff it was made on: a layout flip (same request) keeps it, a scope flip
// (another request) shows none.
test('a line selection survives a layout flip and is not carried into the other scope', async () => {
  await show({ kind: 'unstaged' });
  await userEvent.click(btn('Select added line 2'));
  act(() => setPrefs({ layout: 'split' }));
  await waitFor(() => expect(diff().querySelector('[data-view=split]')).toBeTruthy());
  expect(btn('Select added line 2').getAttribute('aria-pressed')).toBe('true');
  expect(within(diff()).getByRole('toolbar', { name: 'Line selection' }).textContent).toContain('1 line selected');
  act(() => setPrefs({ scope: 'full' }));
  await waitFor(() => expect(within(diff()).queryAllByRole('button', { name: 'Stage hunk' })).toEqual([]));
  await waitFor(() => expect(toggles()).toHaveLength(4));
  expect(within(diff()).queryByRole('toolbar', { name: 'Line selection' })).toBeNull();
  expect(btn('Select added line 2').getAttribute('aria-pressed')).toBe('false');
});

test('a refused selection (STALE_DIFF) is shown in the diff header', async () => {
  await show({ kind: 'unstaged' }, M, { answers: { 'stage.stageLines': json({ error: 'the file changed since its diff was shown', code: 'STALE_DIFF' }, 409) } });
  await userEvent.click(within(diff()).getAllByRole('button', { name: 'Stage hunk' })[0]);
  expect((await within(diff()).findByRole('alert')).textContent).toBe('Could not stage the selection: the file changed since its diff was shown');
});

test.each([
  ['an added file', { kind: 'unstaged' }, dfile({ path: 'src/a.ts', status: 'A' }), {}],
  ['an untracked file', { kind: 'unstaged' }, dfile({ path: 'src/a.ts', status: '?' }), {}],
  ['a renamed file', { kind: 'staged' }, dfile({ path: 'src/a.ts', status: 'R', oldPath: 'old.ts' }), {}],
  ['a commit diff', { kind: 'commit', rev: 'HEAD' }, M, {}],
] as const)('no hunk or line affordances for %s', async (_n, source, file, w) => {
  await show(source as DiffSource, file, { ...w, answers: source.kind === 'commit' ? { 'diff.files': (p: { source: { kind: string } }) => (p.source.kind === 'commit' ? filesResult([file]) : filesResult([], { commit: null })) } : {} });
  expect(toggles()).toEqual([]);
  expect(within(diff()).queryByRole('button', { name: /hunk/ })).toBeNull();
});

// Invariant: File view offers no line toggles, whitespace ignored or not.
test('no affordances in File view', async () => {
  await show({ kind: 'unstaged' });
  act(() => setPrefs({ view: 'file' }));
  await waitFor(() => expect(toggles()).toEqual([]));
  act(() => setPrefs({ ignoreWhitespace: true }));
  await waitFor(() => expect(toggles()).toEqual([]));
});

test('Restore file to this version… (a commit diff) asks, then resets the file to the diff\'s new commit', async () => {
  const w = await show({ kind: 'commit', rev: 'HEAD' }, M, { answers: { 'diff.files': (p: { source: { kind: string } }) => (p.source.kind === 'commit' ? filesResult([M, dfile({ path: 'gone.ts', status: 'D' })]) : filesResult([], { commit: null })) } });
  // The commit is not the graph's selection: its list is the right slot's Changed files panel.
  const list = within(slot()).getByRole('listbox', { name: 'Changed files' });
  await userEvent.click(within(list).getByRole('button', { name: 'Actions for gone.ts' }));
  expect(screen.queryByRole('menuitem', { name: 'Restore file to this version…' })).toBeNull();
  await userEvent.keyboard('{Escape}');
  await userEvent.click(within(list).getByRole('button', { name: 'Actions for src/a.ts' }));
  await userEvent.click(screen.getByRole('menuitem', { name: 'Restore file to this version…' }));
  const d = screen.getByRole('dialog');
  expect(within(d).getByText(`Restore src/a.ts to ${OID('b').slice(0, 7)}?`)).toBeTruthy();
  expect(w.posts('files.restore')).toEqual([]);
  await userEvent.click(within(d).getByRole('button', { name: 'Restore file' }));
  await waitFor(() => expect(w.posts('files.restore')).toEqual([{ oid: OID('b'), path: 'src/a.ts' }]));
});

test('no Restore on an unstaged diff (its new side is the working tree)', async () => {
  await show({ kind: 'unstaged' });
  // The unstaged diff's list is the Changes panel's Unstaged section.
  await userEvent.click(within(within(slot()).getByRole('region', { name: 'Unstaged Files' })).getByRole('button', { name: 'Actions for src/a.ts' }));
  expect(screen.getByRole('menuitem', { name: 'Copy path' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'Restore file to this version…' })).toBeNull();
});

test('a conflicted file in the unstaged diff offers Open in merge tool, which shows the merge tool for it', async () => {
  const U = dfile({ path: 'c.txt', status: 'U' });
  const w = workdirWorld({ unstaged: [U], answers: {
    'conflict.read': { path: 'c.txt', kind: 'bothModified', content: 'binary', base: null, ours: null, theirs: null, worktree: null },
  } });
  render(<Shell />);
  act(() => dispatchTabs({ type: 'open', tab: APP }));
  act(() => openDiff(APP, { kind: 'unstaged' }, { path: 'c.txt' }));
  await userEvent.click(await within(diff()).findByRole('button', { name: 'Open in merge tool' }));
  await waitFor(() => expect(w.posts('conflict.read')).toEqual([{ path: 'c.txt' }]));
  expect(await screen.findByRole('region', { name: 'Merge tool' })).toBeTruthy();
});
