import { openDiffOf } from '@/features/diff/binding';
import { confirmStore } from '@/lib/confirm';
import { contextFor, fileKey, prefsStore, whitespaceFor, type DiffTabState } from '@/state/diff';
import { stashDialogStore } from '@/state/stashDialog';
import { activeTab, tabKey, tabsStore, type Tab } from '@/state/tabs';

// What a hunk or line action acts on, so a result that comes back after the view moved on (another file, another
// tab, Ignore whitespace flipped, the list reloaded, the diff closed, reopened or hidden behind another centre panel)
// is dropped instead of opening a dialog or writing for it.

/** The tab, the diff (its startDiff instance and list generation) and the viewed file's fileKey, as one token. */
export const lineTargetOf = (tab: Tab, s: Pick<DiffTabState, 'instance' | 'generation'> | null, key: string | null): string =>
  `${tabKey(tab)}\u0001${s?.instance ?? 0}\u0001${s?.generation ?? 0}\u0001${key ?? ''}`;

/** The token for what `tab` shows now; null unless it is the active tab and its shown centre panel is a diff of a file. */
export function currentLineTarget(tab: Tab): string | null {
  const active = activeTab(tabsStore.get());
  const s = openDiffOf(tab);
  if (!active || tabKey(active) !== tabKey(tab) || !s?.viewed) return null;
  const p = prefsStore.get();
  return lineTargetOf(tab, s, fileKey(s.viewed, contextFor(p), whitespaceFor(p)));
}

/**
 * Whether a result for `issued` may open a dialog or write now: the view still shows what it was started on, and no
 * modal (a confirmation or the stash dialog) is open, since a late result must never stack on or replace one.
 */
export const mayAct = (tab: Tab, issued: string | null): boolean =>
  issued !== null && currentLineTarget(tab) === issued && !confirmStore.get() && !stashDialogStore.get();
