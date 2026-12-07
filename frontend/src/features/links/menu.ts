import { toast } from 'sonner';
import { clip } from '@/lib/clip';
import { listRepos, listWorktrees, type Repo, type Worktree } from '@/lib/endpoints';
import type { MenuTarget } from '@/lib/route';
import { createStore, useStore } from '@/state/store';
import { dispatchTabs, tabsStore } from '@/state/tabs';
import { commitRepos, disabledReason } from '@/state/useRepos';

// Opens the checkout a code-conductor row ⋮ item names (lib/route.ts → consumeMenuTarget). The names are untrusted:
// each is checked against a fresh cc listing, and the tab is built from the listing's own strings only, never with `sub`.
// App's effect cleanup must not cancel a pending target: under StrictMode the first mount consumes the keys, and the
// second finds nothing to restart (as with cancelLink).
// A target whose exact checkout tab is open is activated at once, before the check (it builds nothing from the names);
// any other is pending — the Shell shows "Opening …" in place of the active tab — until its check ends, a newer target
// or a Back/Forward supersedes it (cancelMenuTarget), or the user acts on the tabs (cancelPendingMenuTarget).

export type Resolved<K extends string> = ({ ok: true } & Record<K, string>) | { ok: false; message: string };

/** The listed project `t` names, refused when unnamed, unlisted, or one the picker disables. */
export function resolveMenuProject(repos: Repo[], t: MenuTarget): Resolved<'project'> {
  if (t.project === null) return { ok: false, message: "Can't open a repository: code-conductor named no project." };
  const repo = repos.find((r) => r.project === t.project);
  if (!repo) return { ok: false, message: `Can't open a repository: code-conductor lists no project “${t.project}”.` };
  const reason = disabledReason(repo);
  if (reason) return { ok: false, message: `Can't open “${repo.project}”: ${reason}` };
  return { ok: true, project: repo.project };
}

/** The listed worktree `name` of `project`, refused when unlisted. */
export function resolveMenuWorktree(project: string, worktrees: Worktree[], name: string): Resolved<'worktree'> {
  const row = worktrees.find((w) => w.worktreeName === name);
  if (!row) return { ok: false, message: `Can't open a repository: project “${project}” has no worktree “${name}”.` };
  return { ok: true, worktree: row.worktreeName };
}

/** The latest target's number; a response for an older one is dropped. */
let latest = 0;

/** The checkout a pending target names, as given (unvalidated: shown as text only); null when none is pending. */
export interface MenuPending { project: string; worktree: string | null }
export const menuPendingStore = createStore<MenuPending | null>(null);
export const useMenuPending = (): MenuPending | null => useStore(menuPendingStore);
export const resetMenuPending = (): void => menuPendingStore.set(null);

/** Supersedes the latest target, pending or still checking an activated tab (a Back/Forward to a tab route). */
export function cancelMenuTarget(): void {
  latest++;
  menuPendingStore.set(null);
}

/** Cancels a pending target before a user's tab action; a no-op otherwise (an activated target's check still reports). */
export function cancelPendingMenuTarget(): void {
  if (menuPendingStore.get()) cancelMenuTarget();
}

/**
 * Activates the open tab of exactly checkout `c` (never a submodule tab); false when none is open. Adds no tab. Matched
 * field by field, not by tabKey: the names are unchecked, and a NUL in one would make its key a submodule tab's.
 */
function activateOpen(c: MenuPending): boolean {
  const index = tabsStore.get().open.findIndex((t) => !t.sub && t.project === c.project && (t.worktree ?? null) === c.worktree);
  if (index === -1) return false;
  dispatchTabs({ type: 'activateIndex', index });
  return true;
}

const refuse = (message: string): void => {
  menuPendingStore.set(null);
  toast.error(clip(message));
};

/**
 * Activates `t`'s open tab at once, else marks it pending; then checks `t` against fresh listings and opens its tab when
 * it was not open. A refusal is one error toast (an activated tab stays active). Never throws.
 */
export async function openMenuTarget(t: MenuTarget): Promise<void> {
  const seq = ++latest;
  const c: MenuPending | null = t.project === null ? null : { project: t.project, worktree: t.worktree };
  const instant = c !== null && activateOpen(c);
  menuPendingStore.set(c && !instant ? c : null);
  try {
    const repos = await listRepos();
    if (seq !== latest) return;
    commitRepos(repos);
    const p = resolveMenuProject(repos, t);
    if (!p.ok) return refuse(p.message);
    let worktree: string | null = null;
    if (t.worktree !== null) {
      const wts = await listWorktrees(p.project);
      if (seq !== latest) return;
      const w = resolveMenuWorktree(p.project, wts, t.worktree);
      if (!w.ok) return refuse(w.message);
      worktree = w.worktree;
    }
    // An activated target dispatches nothing: a late check never pulls the user off a tab chosen since.
    menuPendingStore.set(null);
    if (!instant) dispatchTabs({ type: 'open', tab: { project: p.project, worktree } });
  } catch (e) {
    if (seq === latest) refuse(`Can't open a repository: ${e instanceof Error ? e.message : String(e)}`);
  }
}
