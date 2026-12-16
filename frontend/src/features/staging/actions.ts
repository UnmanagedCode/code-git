import type { FileDiff, Whitespace } from '@/features/diff/api';
import { discardLines, stageLines, unstageLines, type LineSelection, type MappedSelection } from '@/features/workdir/api';
import { confirm } from '@/lib/confirm';
import type { Target } from '@/lib/endpoints';
import { setNotice } from '@/state/diff';
import { clearLineSelection } from '@/state/lineSelection';
import { refreshAfterWrite } from '@/state/workdir';
import { currentLineTarget, mayAct } from './target';
import { hiddenLines, mapIfIgnored, plural, previewLines } from './whitespace';

export type LineAction = 'stage' | 'unstage' | 'discard';
const OPS = { stage: stageLines, unstage: unstageLines, discard: discardLines };
const VERB = { stage: 'stage', unstage: 'unstage', discard: 'discard' };
const TITLE = { stage: 'Stage', unstage: 'Unstage' };
const GERUND = { stage: 'Staging', unstage: 'Unstaging' };

/**
 * Whether to go ahead with `m`: a discard always asks, showing the lines it removes; a stage or unstage asks only when
 * `m` holds whitespace changes Ignore whitespace hid, showing those.
 */
function approve(action: LineAction, fd: FileDiff, m: MappedSelection): Promise<boolean> {
  const n = m.lines.length;
  const hidden = hiddenLines(m);
  const h = hidden.length;
  if (action === 'discard') {
    return confirm({
      title: `Discard ${plural(n, 'line')} of ${fd.path}?`,
      body: `These changes are removed from the working tree.${h ? ` Includes ${plural(h, 'whitespace change')} hidden by Ignore whitespace.` : ''}`,
      preview: previewLines(m.lines),
      irreversible: true,
      confirmLabel: 'Discard lines',
    });
  }
  if (!h) return Promise.resolve(true);
  return confirm({
    title: `${TITLE[action]} ${plural(n, 'line')} of ${fd.path} including ${plural(h, 'hidden whitespace change')}?`,
    body: `Ignore whitespace hides ${plural(h, 'whitespace change')} inside this selection. ${GERUND[action]} applies git's real changes for these lines, so ${h === 1 ? 'it is' : 'they are'} ${VERB[action]}d too.`,
    preview: previewLines(hidden),
    tone: 'default',
    confirmLabel: `${TITLE[action]} with whitespace`,
  });
}

/**
 * Stages, unstages or discards `req` (whole hunks or selected lines, made on `fd` with whitespace `ws`) of the viewed
 * file. With Ignore whitespace on, the selection is mapped onto the real diff first (features/staging/whitespace.ts).
 * A discard asks first, showing the lines it removes; a stage or unstage asks only when hidden whitespace changes come
 * with it. A refusal (STALE_DIFF, SELECTION_UNSUPPORTED, …), from the mapping or the write, goes to the diff header's
 * notice. A mapping that comes back after the view moved on, or while a confirmation or the stash dialog is open
 * (`mayAct`, features/staging/target.ts), is dropped: no dialog, no write. After a write the lists, summary and diff
 * reload, and the selection clears if the view still shows the file it was made on. Resolves whether it ran and
 * succeeded.
 */
export async function applyLines(t: Target, action: LineAction, fd: FileDiff, context: number | 'full', req: LineSelection[], ws: Whitespace): Promise<boolean> {
  const target = currentLineTarget(t);
  if (!req.length || target === null) return false;
  const current = () => currentLineTarget(t) === target;
  const fail = (e: unknown) => setNotice(t, `Could not ${VERB[action]} the selection: ${e instanceof Error ? e.message : String(e)}`);
  const finish = async (ok: boolean): Promise<boolean> => {
    if (current()) clearLineSelection(t);
    await refreshAfterWrite(t);
    return ok;
  };
  setNotice(t, null);
  let m: MappedSelection;
  try {
    m = await mapIfIgnored(t, action, fd, context, req, ws);
  } catch (e) {
    if (!current()) return false;
    fail(e);
    return finish(false);
  }
  if (!mayAct(t, target)) return false;
  if (!(await approve(action, fd, m))) return false;
  try {
    await OPS[action](t, m.request);
  } catch (e) {
    fail(e);
    return finish(false);
  }
  return finish(true);
}
