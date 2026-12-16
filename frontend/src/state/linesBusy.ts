import { createStore, useStore } from './store';

/**
 * Hunk and line actions in flight, counted per target token (features/staging/target.ts). Module-level, not the diff
 * view's state: the view remounts on a tab switch, and the action it started is still running.
 */
export const linesBusyStore = createStore<ReadonlyMap<string, number>>(new Map());
export const resetLinesBusy = (): void => linesBusyStore.set(new Map());

/** One more (`1`) or one fewer (`-1`) action in flight for `target`; a count that reaches zero is removed. */
export function holdLines(target: string, by: 1 | -1): void {
  linesBusyStore.set((m) => {
    const n = (m.get(target) ?? 0) + by;
    const next = new Map(m);
    if (n > 0) next.set(target, n);
    else next.delete(target);
    return next;
  });
}

/** Whether an action started on `target` is still in flight. */
export const useLinesBusy = (target: string): boolean => (useStore(linesBusyStore).get(target) ?? 0) > 0;
