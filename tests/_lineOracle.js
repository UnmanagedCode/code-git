// The line-number oracle the selection differential tests share: what a selection of a file's diff lines should
// leave on the side it applies to, computed from line numbers alone (it never builds a patch).

/** A seeded PRNG (mulberry32): the same seed gives the same cases on every run. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A file's lines, each with its own terminator (the last may have none). */
export const linesOf = (s) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * The intended result, as the side's lines (each with its own terminator). `from` = the side the change applies to (stage: old; unstage/discard: new), `other` = the other side.
 * Within a change block the i-th removed line pairs with the i-th added line; forward keeps unselected removed lines and
 * inserts selected added lines after their pair; reverse keeps unselected added lines and re-inserts selected removed
 * lines before their pair.
 */
export function oracleLines(fd, selected, forward, oldText, newText) {
  const oldL = linesOf(oldText);
  const newL = linesOf(newText);
  const base = forward ? oldL : newL;
  const out = [];
  let cursor = 0; // lines of `base` copied so far
  for (const h of fd.hunks) {
    let prevNo = null;
    for (let i = 0; i < h.lines.length;) {
      const l = h.lines[i];
      if (l.kind === 'context') { prevNo = forward ? l.oldNo : l.newNo; i++; continue; }
      const dels = [];
      const adds = [];
      for (; i < h.lines.length && h.lines[i].kind !== 'context'; i++) (h.lines[i].kind === 'del' ? dels : adds).push(h.lines[i]);
      const own = forward ? dels : adds;
      const [start, count] = forward ? [h.oldStart, h.oldLines] : [h.newStart, h.newLines];
      const before = own.length ? (forward ? own[0].oldNo : own[0].newNo) - 1 : prevNo ?? (count ? start - 1 : start);
      while (cursor < before) out.push(base[cursor++]);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
        const d = dels[k];
        const a = adds[k];
        if (forward) {
          if (d && !selected.has(d)) out.push(oldL[d.oldNo - 1]);
          if (a && selected.has(a)) out.push(newL[a.newNo - 1]);
        } else {
          if (d && selected.has(d)) out.push(oldL[d.oldNo - 1]);
          if (a && !selected.has(a)) out.push(newL[a.newNo - 1]);
        }
      }
      cursor = before + own.length;
      prevNo = null;
    }
  }
  while (cursor < base.length) out.push(base[cursor++]);
  return out;
}

/** oracleLines joined: the side's intended bytes. */
export const oracle = (...args) => oracleLines(...args).join('');
