// Every resize handle (left / right pane, commit-details header, graph column edges) on the seeded `app` world, in a
// matrix of device pixel ratio {1, 1.25, 1.5} × hasTouch {false, true} × {top level, same-origin iframe}, driven by the
// real mouse, CDP touch (hasTouch only) and CDP pen. Per context:
//   A. each handle, dragged from its centre, resizes; the next drag (back) works too — regression guards
//   B. the drawn divider of the panes and the details header, found by pixels in a screenshot: a press on it (and a few px
//      either side) resizes. On the old code, MOUSE and PEN presses reproduce "I click the line and cannot drag" in every
//      context through four presses: left pane −3 px, right pane line press, right pane +3 px, details header −3 px
//      (the left pane's line press and +3 px and the header's line press pass there: the subpixel hit test rounds them
//      into the adjacent strip). CDP TOUCH presses all pass on the old code: Chromium's touch target adjustment snaps a
//      near-line touch into the 8 px strip. They are regression guards.
// Screenshots go to out/splitters/<context>.png (hover, then mid-drag). Fails on a console error, a page error or a ≥400
// response other than the host files.
// Run: node harness/playwright/splitters.mjs   (needs `npm run prepare` first, for frontend/dist)
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { seed } from './seed.mjs';

const { launchBrowser } = await import(BROWSER);
const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out', 'splitters');
mkdirSync(outDir, { recursive: true });

const HOST_URLS = /pluginBridge\.js|pluginTheme\.css/;
const DRAG = 40;
const failures = [];
const check = (cond, what) => { if (cond) console.log(`ok: ${what}`); else { failures.push(what); console.log(`FAIL: ${what}`); } };

const world = await seed();
const browser = await launchBrowser();
const decoder = await (await browser.newContext()).newPage();

// The off-background device-pixel run in a 1-device-pixel-thick screenshot strip → its centre, in CSS px along the strip.
async function lineAt(page, clip, vertical, dpr, [lo, hi]) {
  const png = await page.screenshot({ clip, animations: 'disabled' });
  const along = await decoder.evaluate(async ({ b64, vertical }) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const { data } = g.getImageData(0, 0, bmp.width, bmp.height);
    const n = vertical ? bmp.width : bmp.height;
    const mid = vertical ? Math.floor(bmp.height / 2) : Math.floor(bmp.width / 2);
    const px = (i) => { const o = (vertical ? mid * bmp.width + i : i * bmp.width + mid) * 4; return [data[o], data[o + 1], data[o + 2]]; };
    const key = (p) => p.join(',');
    const counts = new Map();
    for (let i = 0; i < n; i++) counts.set(key(px(i)), (counts.get(key(px(i))) ?? 0) + 1);
    const bg = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const off = [];
    for (let i = 0; i < n; i++) { const p = px(i); if (key(p) !== bg && Math.max(...p.map((v, k) => Math.abs(v - bg.split(',')[k]))) > 12) off.push(i); }
    return { off, n };
  }, { b64: png.toString('base64'), vertical });
  // Only pixels within the handle's rect plus a small margin (master's border sits just outside the strip) can be the divider.
  const start = vertical ? clip.x : clip.y;
  along.off = along.off.filter((i) => { const c = start + (i + 0.5) / dpr; return c >= lo && c <= hi; });
  if (!along.off.length) return null;
  // Contiguous runs of off-background pixels; the divider is the run nearest the window's centre (the strip's).
  const runs = [];
  for (const i of along.off) { const r = runs[runs.length - 1]; if (r && i === r[1] + 1) r[1] = i; else runs.push([i, i]); }
  const [a, z] = runs.sort((p, q) => Math.abs((p[0] + p[1] + 1) / 2 - along.n / 2) - Math.abs((q[0] + q[1] + 1) / 2 - along.n / 2))[0];
  const mid = (a + z + 1) / 2;
  return (vertical ? clip.x : clip.y) + mid / dpr;
}

for (const dpr of [1, 1.25, 1.5]) for (const hasTouch of [false, true]) for (const mode of ['top', 'iframe']) {
  const ctxName = `dpr${dpr}-${hasTouch ? 'touch' : 'notouch'}-${mode}`;
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: dpr, hasTouch });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !HOST_URLS.test(m.text()) && !/^Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400 && !HOST_URLS.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const cdp = await context.newCDPSession(page);
  const inputs = {
    mouse: async (pts) => {
      await page.mouse.move(pts[0][0], pts[0][1]); await page.mouse.down();
      for (const [x, y] of pts.slice(1)) await page.mouse.move(x, y);
      await page.mouse.up();
    },
    pen: async (pts) => {
      const ev = (type, [x, y], buttons) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen' });
      await ev('mouseMoved', pts[0], 0); await ev('mousePressed', pts[0], 1);
      for (const p of pts.slice(1)) await ev('mouseMoved', p, 1);
      await ev('mouseReleased', pts[pts.length - 1], 0);
    },
    ...(hasTouch ? { touch: async (pts) => {
      const t = ([x, y]) => [{ x, y, id: 1 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: t(pts[0]) });
      for (const p of pts.slice(1)) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: t(p) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } } : {}),
  };
  await page.route(`${world.url}/__host`, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0;background:#789"><iframe src="/?project=app" style="position:absolute;left:37px;top:23px;width:1800px;height:1000px;border:0"></iframe></body>' }));
  await page.goto(mode === 'iframe' ? `${world.url}/__host` : `${world.url}/?project=app`);
  const root = mode === 'iframe' ? page.frameLocator('iframe') : page;
  await root.getByRole('separator', { name: 'Resize left pane', exact: true }).waitFor();
  await root.locator('[data-row-id]:not([data-row-id^="wip:"])').first().click();
  await root.getByRole('separator', { name: 'Resize commit information', exact: true }).waitFor();
  await page.mouse.move(5, 5);

  const names = await root.getByRole('separator').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  check(['Resize left pane', 'Resize right pane', 'Resize commit information'].every((n) => names.includes(n)) && names.length >= 4, `${ctxName}: handles found (${names.join(', ')})`);
  const sep = (name) => root.getByRole('separator', { name, exact: true });
  const now = async (name) => Number(await sep(name).getAttribute('aria-valuenow'));
  const axisOf = async (name) => (await sep(name).getAttribute('aria-orientation')) === 'vertical';
  const grows = (name) => (name === 'Resize right pane' ? -1 : 1); // the right pane grows as its handle moves left
  const settle = () => page.waitForTimeout(60);
  // One drag by `d` px along the handle's axis, starting `off` px from the given point.
  const dragAt = async (input, vertical, [x, y], d) => {
    const pts = [[x, y]];
    for (let i = 1; i <= 6; i++) pts.push(vertical ? [x + (d * i) / 6, y] : [x, y + (d * i) / 6]);
    await inputs[input](pts);
    await settle();
  };
  const centre = async (name) => { const b = await sep(name).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

  // A. Every handle, every input: a drag resizes, and the next one (back) works too.
  for (const name of names) {
    const vertical = await axisOf(name);
    for (const input of Object.keys(inputs)) {
      const v0 = await now(name);
      const dir = grows(name);
      await dragAt(input, vertical, await centre(name), dir * DRAG);
      const v1 = await now(name);
      check(v1 === v0 + DRAG, `${ctxName}: A: ${input} drag on "${name}" resizes (${v0} → ${v1})`);
      await dragAt(input, vertical, await centre(name), -dir * DRAG);
      check(await now(name) === v0, `${ctxName}: A: the second ${input} drag on "${name}" works (back to ${v0})`);
    }
  }

  // Hover, then mid-drag, screenshots on the left pane.
  {
    const [x, y] = await centre('Resize left pane');
    await page.mouse.move(x, y);
    await page.screenshot({ path: path.join(outDir, `${ctxName}-hover.png`), animations: 'disabled' });
    await page.mouse.down(); await page.mouse.move(x + 30, y, { steps: 3 });
    await page.screenshot({ path: path.join(outDir, `${ctxName}-drag.png`), animations: 'disabled' });
    await page.mouse.up(); await settle();
    await dragAt('mouse', true, await centre('Resize left pane'), -30);
    await page.mouse.move(5, 5);
  }

  // B. A press on the drawn divider, and a few px either side, resizes.
  for (const name of ['Resize left pane', 'Resize right pane', 'Resize commit information']) {
    const vertical = await axisOf(name);
    const b = await sep(name).boundingBox();
    // A strip across the handle, away from its grip (mid-length) and from the pane's content (low, where it is empty).
    const clip = vertical ? { x: Math.floor(b.x) - 16, y: Math.floor(b.y + b.height) - 120, width: 32, height: 4 } : { x: Math.floor(b.x) + 20, y: Math.floor(b.y) - 16, width: 4, height: 32 };
    const line = await lineAt(page, clip, vertical, dpr, vertical ? [b.x - 2, b.x + b.width + 2] : [b.y - 2, b.y + b.height + 2]);
    check(line !== null, `${ctxName}: B: a divider is drawn at "${name}"`);
    if (line === null) continue;
    for (const input of Object.keys(inputs)) {
      for (const off of [0, -3, 3]) {
        const v0 = await now(name);
        const cross = vertical ? Math.floor(b.y + b.height) - 118 : b.x + 20; // the press stays on the strip's length, away from the grip
        await dragAt(input, vertical, vertical ? [line + off, cross] : [cross, line + off], grows(name) * DRAG);
        const v1 = await now(name);
        check(v1 === v0 + DRAG, `${ctxName}: B: ${input} press ${off >= 0 ? '+' : ''}${off} px from the divider on "${name}" resizes (${v0} → ${v1})`);
        if (v1 !== v0) await dragAt('mouse', vertical, await centre(name), -(v1 - v0) * grows(name));
        await page.mouse.move(5, 5);
      }
    }
  }
  check(errors.length === 0, `${ctxName}: no console errors or ≥400 responses${errors.length ? `:\n${errors.join('\n')}` : ''}`);
  await context.close();
}
await browser.close();
await world.close();
if (failures.length) { console.log(`\n${failures.length} FAILED:\n${failures.map((f) => ` - ${f}`).join('\n')}`); process.exit(1); }
console.log('\nsplitters: all checks passed');
