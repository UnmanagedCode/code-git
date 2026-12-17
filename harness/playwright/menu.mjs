// cc's sidebar row ⋮ items (manifest `menuItems`) on the seeded world (seed.mjs), in light then dark, each on a fresh
// seed. `?ccProject=app` opens app's main checkout; a cc navigate (replace + popstate) to `ccWorktree=feat` opens the
// worktree's tab in place (no reload); with cc's listing (`api/repos`) held, a navigate to the open `app` selects it at
// once, one to `box` shows "Opening box…" in place of the repo, and a tab click cancels it; a cold load to `box` shows
// "Opening box…" until the listing answers, then opens the remote-System project with its badge; `gone` (System
// unreachable) and `ghost` (unlisted) toast the name and change no tab. The cc keys never stay in the URL. Screenshots
// into out/menu/. Fails on a console error or a ≥400 response other than cc's host files.
// Run: node harness/playwright/menu.mjs   (needs `npm run prepare` first, for frontend/dist)
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { seed } from './seed.mjs';
import { toasted } from './toasts.mjs';

const { withPage } = await import(BROWSER);
const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out', 'menu');
mkdirSync(outDir, { recursive: true });

// cc's host files, absent standalone.
const HOST_URLS = /pluginBridge\.js|pluginTheme\.css/;
const check = (cond, what) => { if (!cond) throw new Error(`menu: ${what}`); console.log(`ok: ${what}`); };

for (const scheme of ['light', 'dark']) {
  const world = await seed();
  try {
    await withPage(async (page) => {
      const errors = [];
      page.on('console', (m) => { if (m.type() === 'error' && !HOST_URLS.test(m.text()) && !/^Failed to load resource/.test(m.text())) errors.push(m.text()); });
      page.on('response', (r) => { if (r.status() >= 400 && !HOST_URLS.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width: 1280, height: 800 });
      const shot = async (name) => {
        const file = path.join(outDir, `${name}-${scheme}.png`);
        await page.screenshot({ path: file, animations: 'disabled' });
        console.log(`screenshot: ${file}`);
      };
      const heading = (name) => page.getByRole('heading', { name, exact: true });
      const tabs = page.getByRole('tablist', { name: 'Open repositories', exact: true }).getByRole('tab');
      const selectedTab = () => page.locator('[role="tab"][aria-selected="true"]').textContent();
      const search = () => page.evaluate(() => location.search);
      const navigate = (q) => page.evaluate((s) => { history.replaceState(null, '', s); window.dispatchEvent(new PopStateEvent('popstate')); }, q);
      const opening = (label) => page.getByRole('status').getByText(`Opening ${label}…`, { exact: true });
      const summary = page.locator('header[aria-label="Repository summary"]');
      // cc's project listing, held while `holding`: each request then waits in `held` until unhold() lets it through.
      const isListing = (u) => new URL(u).pathname.endsWith('/api/repos');
      let holding = false;
      const held = [];
      let onHeld = () => {};
      await page.route((u) => isListing(u), (route) => {
        if (!holding) return route.continue();
        held.push(route);
        onHeld();
      });
      const hold = () => { holding = true; };
      /** Runs `action` and resolves once a listing it requested is held. */
      const heldBy = async (action) => {
        const caught = new Promise((r) => { onHeld = r; });
        await action();
        await caught;
        onHeld = () => {};
      };
      const unhold = async () => {
        holding = false;
        for (const route of held.splice(0)) await Promise.all([page.waitForResponse((r) => isListing(r.url())), route.continue()]);
      };
      // The page counts the listings whose body it has read (init script below): once `n` are read, one macrotask later
      // every continuation awaiting them (openMenuTarget's, then React's sync render) has run.
      const listingsHandled = async (n) => {
        await page.waitForFunction((k) => window.__listingsRead >= k, n);
        await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
      };
      await page.addInitScript(() => {
        window.__listingsRead = 0;
        const json = Response.prototype.json;
        Response.prototype.json = function () {
          const p = json.call(this);
          if (new URL(this.url).pathname.endsWith('/api/repos')) p.finally(() => { window.__listingsRead++; }).catch(() => {});
          return p;
        };
      });

      // 1. A project row on load: app's main checkout, the cc keys replaced by its route
      await page.goto(`${world.url}/?ccProject=app`);
      await heading('app').waitFor();
      check(await search() === '?project=app', 'Open repository on load opens app and leaves ?project=app in the URL');
      check(await tabs.count() === 1, 'one tab is open');
      await shot('project');

      // 2. A worktree row on the open page (cc's navigate): retargets in place
      await page.evaluate(() => { window.menuMarker = 'kept'; });
      await navigate('?ccProject=app&ccWorktree=feat');
      await heading('app/feat').waitFor();
      check(await tabs.count() === 2, 'Open worktree adds app/feat beside app');
      check(await selectedTab() === 'app/feat', 'app/feat is the active tab');
      check(await search() === '?project=app&worktree=feat', 'the URL holds the worktree tab\'s route');
      check(await page.evaluate(() => window.menuMarker) === 'kept', 'the page did not reload');
      await shot('worktree');

      // 2b. The listing held: an open checkout is selected at once; one not open shows "Opening …"; a tab click cancels it
      hold();
      await heldBy(() => navigate('?ccProject=app'));
      await heading('app').waitFor();
      check(await selectedTab() === 'app' && held.length === 1, 'an open checkout is selected while its listing is still held');
      await shot('instant');
      await heldBy(() => navigate('?ccProject=box'));
      await opening('box').waitFor();
      check(await summary.count() === 0, '"Opening box…" replaces the repo header while box\'s listing is held');
      await shot('opening');
      await page.getByRole('tab', { name: 'app', exact: true }).click();
      await heading('app').waitFor();
      check(await opening('box').count() === 0, 'a tab click cancels the pending target');
      await shot('cancelled');
      const read = await page.evaluate(() => window.__listingsRead);
      await unhold();
      await listingsHandled(read + 2);
      check(await tabs.count() === 2 && await selectedTab() === 'app', 'the released listings add no tab and keep app selected');

      // 3. A project on a remote System, on a cold load with the listing held: "Opening box…" until it answers, then box
      // opens like a local one, with the System badge
      hold();
      await page.goto(`${world.url}/?ccProject=box`);
      await opening('box').waitFor();
      check(await summary.count() === 0, 'a cold load to box shows "Opening box…" in place of the restored tab');
      await shot('opening-cold');
      await unhold();
      await heading('box').waitFor();
      await summary.getByText('docker · box-host', { exact: true }).waitFor();
      check(await tabs.count() === 3, 'box opens beside the persisted tabs');
      check(await search() === '?project=box', 'the URL holds box\'s route');
      await shot('remote');

      // 4. A project the picker disables: an error toast with the name and the reason, no tab change
      await toasted(page, /“gone”.*could not be reached/, () => navigate('?ccProject=gone&ccWorktree=w'));
      check(await tabs.count() === 3 && await selectedTab() === 'box', 'an unreachable project changes no tab');
      check(await search() === '?project=box', 'the refused cc keys gave way to the active tab\'s route');
      await shot('refused-unreachable');

      // 5. An unlisted project: an error toast quoting it
      await toasted(page, /no project “ghost”/, () => navigate('?ccProject=ghost'));
      check(await tabs.count() === 3 && await selectedTab() === 'box', 'an unknown project changes no tab');
      check(await search() === '?project=box', 'the URL still holds the active tab\'s route');
      await shot('refused-unknown');

      check(errors.length === 0, `no console errors or failed requests (${errors.join(' | ')})`);
    });
  } finally {
    await world.close();
  }
}
console.log('menu: all checks passed');
