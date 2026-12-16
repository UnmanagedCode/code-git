import { contextFor, diffStore, fileKey, prefsStore, whitespaceFor } from '@/state/diff';
import { activeTab, tabKey, tabsStore, type Tab } from '@/state/tabs';

// What a hunk or line action acts on, so a result that comes back after the view moved on (another file, another
// tab, Ignore whitespace flipped, the list reloaded) is dropped instead of opening a dialog or writing for it.

/** The tab, the viewed file's fileKey (path, context, whitespace) and the diff list generation, as one token. */
export const lineTargetOf = (tab: Tab, key: string | null, generation: number): string => `${tabKey(tab)}\u0001${key ?? ''}\u0001${generation}`;

/** The token for what `tab` shows now; null when it is not the active tab or views no file. */
export function currentLineTarget(tab: Tab): string | null {
  const active = activeTab(tabsStore.get());
  const s = diffStore.get().get(tabKey(tab));
  if (!active || tabKey(active) !== tabKey(tab) || !s?.viewed) return null;
  const p = prefsStore.get();
  return lineTargetOf(tab, fileKey(s.viewed, contextFor(p), whitespaceFor(p)), s.generation);
}
