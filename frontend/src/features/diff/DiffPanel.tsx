import { useEffect, useMemo, useRef, useState } from 'react';
import { applyLines, type LineAction } from '@/features/staging/actions';
import { HunkActions } from '@/features/staging/HunkActions';
import { canPartial } from '@/features/staging/partial';
import { currentLineTarget, lineTargetOf, mayAct } from '@/features/staging/target';
import { hiddenLines, mapIfIgnored, previewLines } from '@/features/staging/whitespace';
import { SelectionBar } from '@/features/staging/SelectionBar';
import { openStashSave } from '@/features/stash/actions';
import { StashViewSwitch } from '@/features/stash/StashViewSwitch';
import { stashViewOf } from '@/features/stash/views';
import type { LineSelection } from '@/features/workdir/api';
import { extendRange, hunkRequest, lineKey, toggle, toRequest } from '@/features/staging/selection';
import { useGraphData } from '@/state/graph';
import { useFileView } from '@/state/fileView';
import { clearLineSelection, setLineSelection, useLineSelection } from '@/state/lineSelection';
import { useStore } from '@/state/store';
import {
  contextFor, diffStore, fileKey, forceFile, loadFile, loadList, prefsStore, setNotice, setSelection, whitespaceFor,
} from '@/state/diff';
import { tabKey, type Tab } from '@/state/tabs';
import { workdirOf, workdirStore } from '@/state/workdir';
import type { Marks, StagingView } from './CodeLine';
import { DiffHeader } from './DiffHeader';
import { DiffFilesButton } from './DiffFileList';
import { orderedFiles } from './fileTree';
import { FileView } from './FileView';
import { languageFor } from './highlight';
import { useTokenizer } from './highlight/useTokenizer';
import { changeBlocks } from './model';
import { openConflict } from '@/features/conflicts/open';
import { closeDiff, openDiff } from './openDiff';
import { copyPatch, downloadPatch, patchPaths, patchSource } from './patch';
import { SearchBar } from './SearchBar';
import { useDiffKeys } from './useDiffKeys';
import { buildRows, findMatches, highlightSides, layoutFor } from './viewRows';

const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

function DiffView({ tab }: { tab: Tab }) {
  const state = useStore(diffStore).get(tabKey(tab));
  const prefs = useStore(prefsStore);
  const tokenize = useTokenizer(prefs.syntax);
  const rootRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const [changeIndex, setChangeIndex] = useState(0);

  const list = state?.list;
  const result = list?.result ?? null;
  const files = result?.files ?? [];
  // Previous / next file step through the files in the order the file list shows them.
  const view = useFileView();
  const ordered = useMemo(() => orderedFiles(files, view), [files, view]);
  const file = files.find((f) => f.path === state?.viewed) ?? null;
  const context = contextFor(prefs);
  const ws = whitespaceFor(prefs);
  const key = file ? fileKey(file.path, context, ws) : null;
  const fileState = key ? state?.files.get(key) : undefined;
  const forced = !!file && !!state?.forced.includes(file.path);
  const wantFile = !!file && !file.binary && file.status !== 'U' && (!file.oversized || forced) && list?.whitespace === ws;
  // Scope decides the request (context) and the hunk headers; layout only how the rows render.
  const layout = layoutFor(prefs);
  const headers = prefs.scope === 'hunk';

  useEffect(() => { rootRef.current?.focus({ preventScroll: true }); }, []);
  // Ignore whitespace changes numstat too: the list is reloaded for it.
  useEffect(() => {
    if (list && !list.loading && list.whitespace !== ws) void loadList(tab);
  }, [ws, list?.whitespace, list?.loading]);
  useEffect(() => {
    if (wantFile && file && !fileState) void loadFile(tab, file, context, ws);
  }, [key, wantFile, !!fileState]);
  useEffect(() => { setChangeIndex(0); }, [key, layout, headers]);
  useEffect(() => { if (searchOpen) inputRef.current?.focus(); }, [searchOpen]);

  const diff = fileState?.diff ?? null;
  const lang = file ? languageFor(file.path) : null;
  const segs = useMemo(() => (diff && prefs.syntax ? highlightSides(diff.hunks, lang, tokenize) : null), [diff, lang, tokenize, prefs.syntax]);
  const rows = useMemo(() => (diff ? buildRows(diff, layout, headers, segs) : []), [diff, layout, headers, segs]);
  const changeCount = useMemo(() => (diff ? changeBlocks(diff.hunks).length : 0), [diff]);
  const matches = useMemo(() => (searchOpen ? findMatches(rows, query) : []), [rows, query, searchOpen]);
  const current = matches.length ? Math.min(matchIndex, matches.length - 1) : -1;
  const marks = useMemo<Marks>(() => {
    const byCell = new Map<string, { start: number; end: number }[]>();
    for (const m of matches) byCell.set(m.cellId, [...(byCell.get(m.cellId) ?? []), m]);
    const c = matches[current];
    return { byCell, current: c ? { cellId: c.cellId, range: c } : null };
  }, [matches, current]);
  useEffect(() => { setMatchIndex(0); }, [query, key, layout, headers]);

  // Hunk and line staging (features/staging), for an unstaged or staged diff of a modified file only.
  const generation = state?.generation ?? 0;
  const sel = useLineSelection(tab, key, generation);
  // Busy for the file an action was started on only: another file, tab or whitespace setting is not blocked by it.
  // Counted per target, so actions in flight on several files keep each busy until its own settles.
  const target = lineTargetOf(tab, state ?? null, key);
  const [busy, setBusy] = useState<ReadonlyMap<string, number>>(new Map());
  const linesBusy = (busy.get(target) ?? 0) > 0;
  const hold = (t: string, by: 1 | -1) => setBusy((m) => {
    const n = (m.get(t) ?? 0) + by;
    const next = new Map(m);
    if (n > 0) next.set(t, n);
    else next.delete(t);
    return next;
  });
  const partial = !!file && !!state && canPartial(file, diff, prefs, state.source);
  const section = state?.source.kind === 'staged' ? 'staged' : 'unstaged';
  const runLines = (action: LineAction, req: ReturnType<typeof toRequest>) => {
    if (!diff) return;
    const issued = target;
    hold(issued, 1);
    void applyLines(tab, action, diff, context, req, ws).finally(() => hold(issued, -1));
  };
  // Lines are stashed only from a file with nothing staged (stash.pushLines refuses it otherwise).
  useStore(workdirStore);
  const stagedFiles = workdirOf(tab).staged?.files;
  const stashable = section === 'unstaged' && !!file && !!stagedFiles && !stagedFiles.some((f) => f.path === file.path);
  // With Ignore whitespace on, the selection is mapped first: the dialog counts the real lines and notes the hidden ones.
  // A mapping that comes back after the view moved on, or while a confirmation or stash dialog is open, is dropped.
  const stashLines = (req: LineSelection[]) => {
    if (!diff || !req.length) return;
    const issued = target;
    hold(issued, 1);
    setNotice(tab, null);
    void mapIfIgnored(tab, 'stash', diff, context, req, ws).then((m) => {
      if (!mayAct(tab, issued)) return;
      const hidden = previewLines(hiddenLines(m));
      openStashSave(tab, { mode: 'lines', request: m.request, count: m.lines.length, ...(hidden.length ? { hidden } : {}) });
    }, (e: unknown) => {
      if (currentLineTarget(tab) === issued) setNotice(tab, `Could not stash the selection: ${e instanceof Error ? e.message : String(e)}`);
    }).finally(() => hold(issued, -1));
  };
  const staging = useMemo<StagingView | undefined>(() => (partial && diff && key ? {
    selected: sel.keys,
    onToggle: (h, i, shift) => {
      const k = lineKey(h, i);
      const keys = shift && sel.anchor ? new Set([...sel.keys, ...extendRange(diff, sel.anchor, k)]) : toggle(sel.keys, k);
      setLineSelection(tab, { fileKey: key, generation, keys, anchor: shift && sel.anchor ? sel.anchor : k });
    },
    hunkActions: (h) => (
      <HunkActions section={section} busy={linesBusy} onAction={(a) => runLines(a, hunkRequest(diff, h))} onStash={stashable ? () => stashLines(hunkRequest(diff, h)) : undefined} />
    ),
  } : undefined), [partial, diff, key, sel, generation, section, linesBusy, stashable, ws]);
  const stashes = useGraphData(tab).refs?.stashes;
  const stashView = result?.commit && stashes ? stashViewOf(stashes, result.commit.oid) : null;
  useEffect(() => {
    if (current !== -1) rootRef.current?.querySelector('[data-match-current]')?.scrollIntoView({ block: 'center' });
  }, [current, matches]);

  const goChange = (k: number) => {
    if (!changeCount || prefs.view !== 'diff') return;
    const next = Math.max(0, Math.min(changeCount - 1, k));
    setChangeIndex(next);
    rootRef.current?.querySelector(`[data-change-index="${next}"]`)?.scrollIntoView({ block: 'center' });
  };
  const step = (d: 1 | -1) => { if (matches.length) setMatchIndex((current + d + matches.length) % matches.length); };
  const closeSearch = () => { setSearchOpen(false); rootRef.current?.focus({ preventScroll: true }); };
  const onKeyDown = useDiffKeys({
    find: () => { setSearchOpen(true); inputRef.current?.focus(); inputRef.current?.select(); },
    nextChange: () => goChange(changeIndex + 1),
    prevChange: () => goChange(changeIndex - 1),
    escape: () => (searchOpen ? closeSearch() : closeDiff(tab)),
  });

  if (!state) return null;
  const viewedIndex = file ? ordered.indexOf(file) : -1;
  const pickFile = (i: number) => { const f = ordered[i]; if (f) setSelection(tab, [f.path], f.path); };
  const psource = result ? patchSource(state.source, result) : state.source;

  return (
    <section ref={rootRef} aria-label="Diff" tabIndex={-1} className="flex h-full min-h-0 flex-col outline-none" onKeyDown={onKeyDown}>
      <DiffHeader
        source={state.source}
        result={result}
        loading={!!list?.loading}
        selectedCount={state.selected.length}
        notice={state.notice}
        filesControl={files.length > 0 && <DiffFilesButton tab={tab} count={files.length} />}
        parentControl={stashView && <StashViewSwitch tab={tab} stash={stashView.stash} view={stashView.view} path={state.viewed} />}
        onParent={(parent) => state.source.kind === 'commit' && openDiff(tab, { ...state.source, parent }, state.viewed ? { path: state.viewed } : {})}
        onRefresh={() => void loadList(tab)}
        onPatch={(how, selectedOnly) => void (how === 'download' ? downloadPatch : copyPatch)(tab, psource, selectedOnly ? patchPaths(files.filter((f) => state.selected.includes(f.path))) : undefined)}
        onClose={() => closeDiff(tab)}
      />
      {list?.error ? (
        <div className="p-4 text-sm" role="alert">
          <p className="text-destructive">
            {list.error.code === 'OUTPUT_TOO_LARGE'
              ? `This diff is too large to list${list.error.limitBytes ? ` (its file list is over ${mb(list.error.limitBytes)})` : ''}.`
              : list.error.message}
          </p>
        </div>
      ) : !result ? (
        <p className="p-4 text-sm text-muted-foreground">Loading files…</p>
      ) : !files.length ? (
        <p className="p-4 text-sm text-muted-foreground">No changes.</p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {file && (
            <FileView
              file={file}
              state={fileState}
              forced={forced}
              prefs={prefs}
              rows={rows}
              marks={marks}
              changeCount={changeCount}
              changeIndex={changeIndex}
              onChange={goChange}
              onFile={(d) => pickFile(viewedIndex + d)}
              canPrevFile={viewedIndex > 0}
              canNextFile={viewedIndex !== -1 && viewedIndex < ordered.length - 1}
              onForce={() => forceFile(tab, file.path)}
              onOpenConflict={state.source.kind === 'unstaged' || state.source.kind === 'staged' ? () => void openConflict(tab, file.path) : undefined}
              staging={staging}
              selectionBar={staging && diff && (
                <SelectionBar
                  count={sel.keys.size} section={section} busy={linesBusy} onAction={(a) => runLines(a, toRequest(diff, sel.keys))}
                  onStash={stashable ? () => stashLines(toRequest(diff, sel.keys)) : undefined} onClear={() => clearLineSelection(tab)}
                />
              )}
              search={searchOpen && (
                <SearchBar query={query} onQuery={setQuery} index={current} count={matches.length} onNext={() => step(1)} onPrev={() => step(-1)} onClose={closeSearch} inputRef={inputRef} />
              )}
            />
          )}
        </div>
      )}
    </section>
  );
}

/** The center on-demand panel: the active tab's diff (each tab keeps its own). */
export function DiffPanel({ tab }: { tab: Tab | null }) {
  return tab ? <DiffView key={tabKey(tab)} tab={tab} /> : null;
}
