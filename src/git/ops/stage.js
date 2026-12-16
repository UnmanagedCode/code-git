import { Refusal } from '../../refusals.js';
import { commitOid } from '../diff/source.js';
import { bad, filePath, FROM_STDIN, nulPaths, paramsObject, pathList } from '../params.js';
import { undoRecord } from '../refs/undo.js';
import { discardGates, discardSnapshot, discardWrites } from '../stage/discard.js';
import { STAGE_LIMITS } from '../stage/limits.js';
import { applyContextFor, readFileDiffText, readSelectionPatch, selectionParams } from '../stage/readSelection.js';
import { buildSelectionPatch } from '../stage/selection.js';
import { mapIgnoreWhitespace, withNewlineBlock } from '../stage/wsMap.js';
import { plans } from '../undo/plans.js';
import { assertWorktree } from '../worktree.js';

// Stage, unstage and discard whole files. Multi-path commands read their paths from stdin
// (`--pathspec-from-file=- --pathspec-file-nul`); `ls-files` and `clean` have no such option, so their paths go after
// `--` in chunks of STAGE_LIMITS.argvChunkBytes. GIT_LITERAL_PATHSPECS=1 (BASE_ENV) applies to both.


/** `{paths}` or `{all: true}`, exactly one. */
function pathsOrAll(raw, op) {
  const p = paramsObject(raw, ['paths', 'all'], op);
  if ((p.all === undefined) === (p.paths === undefined)) throw bad(`${op} takes exactly one of paths and all`);
  if (p.all !== undefined) {
    if (p.all !== true) throw bad('all must be true');
    return { all: true, paths: null };
  }
  return { all: false, paths: pathList(p.paths, 'paths', { max: STAGE_LIMITS.maxPaths }) };
}

/**
 * How each line action reads the file's diff and applies the rebuilt patch. stage: index → worktree, forward, onto the
 * index; unstage: HEAD → index, reverse, onto the index; discard: index → worktree, reverse, onto the worktree.
 */
const LINE_ACTIONS = {
  stage: { cached: false, direction: 'forward', apply: ['--cached'] },
  unstage: { cached: true, direction: 'reverse', apply: ['--cached', '-R'] },
  discard: { cached: false, direction: 'reverse', apply: ['-R'] },
};

/**
 * The diff a line action reads (readFileDiffText's `revs`): HEAD → index when `cached`, else index → worktree. An unborn
 * HEAD has no HEAD → index diff to select from: PARTIAL_UNSUPPORTED.
 */
async function selectionRevs(git, cached) {
  if (!cached) return [];
  const head = await commitOid(git, 'HEAD');
  if (!head) throw new Refusal('PARTIAL_UNSUPPORTED', 'a file with no commit yet can only be unstaged whole');
  return ['--cached', '--end-of-options', head];
}

async function applySelection(git, p, action) {
  await assertWorktree(git);
  const a = LINE_ACTIONS[action];
  const revs = await selectionRevs(git, a.cached);
  const bytes = await readSelectionPatch(git, p, { revs, direction: a.direction });
  // The flags override apply.whitespace / apply.ignoreWhitespace; git checks the context, so a race fails instead of fuzzing.
  await git(['apply', ...a.apply, '--whitespace=nowarn', '--no-ignore-whitespace', '-'], { stdin: bytes });
  return { path: p.path, ...(action === 'discard' ? { patchB64: bytes.toString('base64') } : {}) };
}

/**
 * What stage.mapLines checks per action: the diff it reads (`cached`) and the directions the write op builds. `stash`
 * is stash.pushLines, which reads index → worktree and builds both (wiki: gotchas/stash).
 */
const MAP_ACTIONS = {
  ...Object.fromEntries(Object.entries(LINE_ACTIONS).map(([k, a]) => [k, { cached: a.cached, directions: [a.direction] }])),
  stash: { cached: false, directions: ['forward', 'reverse'] },
};

/**
 * A selection made on the file's Ignore-whitespace diff as the request the write op takes (docs/protocol.md →
 * stage.mapLines). Reads both diffs, maps (stage/wsMap.js), then builds every patch the write op would, so a selection
 * the write op would refuse is refused here, before the user is asked anything.
 */
async function mapSelection(git, p) {
  await assertWorktree(git);
  const a = MAP_ACTIONS[p.action];
  const revs = await selectionRevs(git, a.cached);
  const read = (context, whitespace = 'none') => readFileDiffText(git, p.path, { revs, context, whitespace });
  const wsText = await read(p.context, 'all');
  const realText = await read(p.context);
  const applyContext = applyContextFor(p.context);
  const applyText = applyContext === p.context ? realText : await read(applyContext);
  const check = (m) => { for (const d of a.directions) buildSelectionPatch(realText, m.hunks, d, applyText); };
  let mapped = mapIgnoreWhitespace(wsText, realText, p.hunks);
  try {
    check(mapped);
  } catch (e) {
    if (e.code !== 'SELECTION_UNSUPPORTED') throw e;
    // A missing end-of-file newline change `-w` did not show; a second refusal names a line the user can select.
    const extended = withNewlineBlock(wsText, realText, mapped);
    if (!extended) throw e;
    check(extended);
    mapped = extended;
  }
  return { request: { path: p.path, context: p.context, hunks: mapped.hunks }, lines: mapped.lines };
}

export const ops = [
  {
    name: 'stage.files',
    kind: 'write',
    params: (raw) => pathsOrAll(raw, 'stage.files'),
    async run(git, p) {
      await assertWorktree(git);
      if (p.all) await git(['add', '-A']);
      else await git(['add', '-A', ...FROM_STDIN], { stdin: nulPaths(p.paths) });
      return { paths: p.paths };
    },
  },
  {
    name: 'stage.unstageFiles',
    kind: 'write',
    params: (raw) => pathsOrAll(raw, 'stage.unstageFiles'),
    async run(git, p) {
      await assertWorktree(git);
      // An unborn HEAD has nothing to reset to: unstaging removes the entries from the index.
      const born = (await commitOid(git, 'HEAD')) !== null;
      if (born) {
        if (p.all) await git(['reset', '-q']);
        else await git(['reset', '-q', ...FROM_STDIN], { stdin: nulPaths(p.paths) });
      } else if (p.all) {
        await git(['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', '.']);
      } else {
        await git(['rm', '--cached', '-r', '-q', '--ignore-unmatch', ...FROM_STDIN], { stdin: nulPaths(p.paths) });
      }
      return { paths: p.paths };
    },
  },
  {
    name: 'stage.discardFiles',
    kind: 'write',
    params(raw) {
      const p = paramsObject(raw, ['tracked', 'untracked'], 'stage.discardFiles');
      const tracked = pathList(p.tracked ?? [], 'tracked', { min: 0, max: STAGE_LIMITS.maxPaths }).map(filePath);
      const untracked = pathList(p.untracked ?? [], 'untracked', { min: 0, max: STAGE_LIMITS.maxPaths });
      if (!tracked.length && !untracked.length) throw bad('stage.discardFiles needs at least one path');
      if (tracked.length + untracked.length > STAGE_LIMITS.maxPaths) throw bad(`at most ${STAGE_LIMITS.maxPaths} paths`);
      return { tracked, untracked };
    },
    async run(git, p) {
      await assertWorktree(git);
      await discardGates(git, p);
      // What the paths hold now, before anything is removed: the undo restores from it.
      const snapshot = await discardSnapshot(git, [...p.tracked, ...p.untracked]);
      await discardWrites(git, p);
      return { tracked: p.tracked, untracked: p.untracked, undo: undoRecord({ discard: { snapshot, tracked: p.tracked, untracked: p.untracked } }) };
    },
    undo: plans.discardFiles,
  },
  {
    name: 'stage.mapLines',
    kind: 'read',
    params(raw) {
      const { action, ...selection } = paramsObject(raw, ['action', 'path', 'context', 'hunks'], 'stage.mapLines');
      if (typeof action !== 'string' || !Object.hasOwn(MAP_ACTIONS, action)) throw bad(`action must be one of ${Object.keys(MAP_ACTIONS).join(', ')}`);
      return { action, ...selectionParams(selection, 'stage.mapLines') };
    },
    run: mapSelection,
  },
  {
    name: 'stage.stageLines',
    kind: 'write',
    params: (raw) => selectionParams(raw, 'stage.stageLines'),
    run: (git, p) => applySelection(git, p, 'stage'),
  },
  {
    name: 'stage.unstageLines',
    kind: 'write',
    params: (raw) => selectionParams(raw, 'stage.unstageLines'),
    run: (git, p) => applySelection(git, p, 'unstage'),
  },
  {
    name: 'stage.discardLines',
    kind: 'write',
    params: (raw) => selectionParams(raw, 'stage.discardLines'),
    run: (git, p) => applySelection(git, p, 'discard'),
    undo: plans.discardLines,
  },
];
