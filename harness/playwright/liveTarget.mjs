// The preflight every live script shares: cc's address and health, then the named checkouts resolved against cc's
// project list. There is no default target: a project list names one machine's cc.

/** Why the picker disables a cc project row (mirrors `disabledReason` in frontend/src/state/useRepos.ts), else null. */
export const disabledReason = (p) => (p.degraded ? `degraded: ${p.degraded}` : p.systemUnreachable ? p.systemUnreachable
  : p.gitRefusal ? `git refused: ${p.gitRefusal}` : p.isGitRepo === false ? 'not a git repo' : null);

/**
 * Checks CONDUCTOR_URL and cc's health, then resolves `args` (`project[/worktree]`) against cc's project list.
 * Throws `<script>: …` before anything boots. The only way a live script reaches cc here is a GET.
 * → { cc, ccGet, projects, targets: [{ project, worktree }] }
 */
export async function liveTargets(script, args, { many = false } = {}) {
  const cc = process.env.CONDUCTOR_URL;
  if (!cc) throw new Error(`${script}: CONDUCTOR_URL is not set: point it at the live cc (see harness/playwright/README.md)`);
  const ccGet = async (p) => { const r = await fetch(`${cc}${p}`); if (!r.ok) throw new Error(`${script}: GET ${p} → ${r.status}`); return r.json(); };
  const health = await ccGet('/api/health');
  if (health.app !== 'code-conductor') throw new Error(`${script}: ${cc} is not a code-conductor: ${JSON.stringify(health)}`);
  if (args.length === 0) {
    throw new Error(`${script}: NO_TARGET: name the checkout to open: CONDUCTOR_URL=… node harness/playwright/${script}.mjs project[/worktree]${many ? ' …' : ''}`);
  }
  if (!many && args.length > 1) throw new Error(`${script}: one checkout only (got ${args.length})`);
  const projects = await ccGet('/api/projects');
  const targets = args.map((s) => {
    const parts = s.split('/');
    if (parts.length > 2 || parts.some((x) => x === '')) throw new Error(`${script}: bad target '${s}': expected project[/worktree]`);
    const [project, worktree = null] = parts;
    const p = projects.find((x) => x.name === project);
    const names = (p?.worktrees ?? []).map((w) => w.worktreeName);
    const why = !p ? 'no such project' : disabledReason(p)
      ?? (worktree && !names.includes(worktree) ? `${project}'s worktrees: ${names.join(', ') || 'none'}` : null);
    if (why) throw new Error(`${script}: ${s} is not a checkout in cc (${why})`);
    return { project, worktree };
  });
  return { cc, ccGet, projects, targets };
}
