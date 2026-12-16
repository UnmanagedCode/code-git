# Diff view: scope, layout, Ignore whitespace

The viewer's choices are three independent prefs in `DiffPrefs` (`frontend/src/state/diff.ts`), set from `DiffToggles` (`features/diff/DiffToggles.tsx`), which both the main diff (`FileView`) and the File history viewer (`history/CommitFileView.tsx`) render. User-facing behaviour: `docs/features.md` → Diff.

## Glossary

- **Scope** (`scope`: Hunk / Full): how much of the file the diff shows. It is the *request*: `contextFor` gives the chosen context in Hunk scope, `'full'` (one whole-file hunk) in Full scope and File view.
- **Layout** (`layout`: Inline / Split): how rows are laid out. Render-only: `fileKey` (path + context + whitespace) holds no layout, so a flip never refetches.
- **Ignore whitespace** (`ignoreWhitespace`): `whitespaceFor` maps it to the wire value, `all` (git `-w`) or `none`. The backend still accepts `eol` / `change`; the UI never sends them.

## Decisions and gotchas

- **Full scope has no hunk headers, so no hunk actions.** Its single whole-file hunk's header carries nothing useful; `buildRows(…, headers = scope === 'hunk', …)` hides it. Line toggles still work in Full scope (against `context: 'full'`).
- **Hunk+Split needs no renderer of its own.** `SplitView` already draws `type: 'hunk'` rows through `HunkHeader` with `staging.hunkActions`.
- **Under Ignore whitespace a selection is mapped in the backend, and the write ops stay `-w`-blind.** A `-w` diff drops whitespace-only edits and takes context from one side's whitespace, so its selection does not describe the file's real changes. `stage.mapLines` (`src/git/stage/wsMap.js`) maps it onto the real diff and returns a request the unchanged write ops take (a `whitespace` key there is still `BAD_PARAMS`). Why the backend: only it holds both diffs as latin1 bytes plus the parser and builder the exact-bytes guarantee rests on; a UI mapping would need a second `diff.file` read and a TS copy of the number rules, and the write ops would have to trust a client-made request anyway. One apply path serves both modes, and `stash.pushLines` needed no change.
- **The mapping goes by line numbers in runs that never cross a shown hunk's gap.** A run is selected change lines with no unselected change between them, inside one `-w` hunk; everything real inside its old/new spans is applied, hidden whitespace edits included. The gap between two shown hunks was never on screen, so it is never applied; which hidden edits count as "between" therefore depends on the context setting, by design.
- **A confirmation appears only when hidden edits come along** (`applyLines`, `features/staging/actions.ts`): applying what the view hid is the surprise, a toast cannot be declined and a discard cannot be taken back; per-hunk badges would cost two more diff reads per file view and miss arbitrary selections. Discard and stash fold it into the dialog they already show.
- **Under `-w` a whitespace-only file leaves the list.** git keeps it in `--raw` but leaves it out of `--numstat`, and `diff.files` drops a record without counts ([[diff-parsing]]), so it disappears rather than showing "No content changes". A whitespace-only rename stays (a rename is a change), with git's `0 0`.
- **`-w`, not `-b`.** `-b` still shows `a=b` → `a = b`; one on/off toggle should hide a reformat entirely. No `--ignore-blank-lines`: it changes which lines count and moves hunk boundaries.
- **`parsePrefs` keeps known keys only**, each validated on its own (else its default), and the store writes a changed value back once at load. A legacy `mode` or `whitespace` key is dropped and never migrated: an old stored value loads as Hunk+Inline, whitespace shown.
- **A line selection is keyed by `fileKey` and list `generation`** (`state/lineSelection.ts`). A layout flip keeps it. A scope flip asks for another `fileKey`, so the selection does not show there, and comes back on flipping back while the list is unchanged. A whitespace flip reloads the list (new `generation`), which drops it.
