// Kit mode: hold an empty bubble to record into it (with Chromium's fake
// microphone, which plays a beep), and chop a file of hits across the bubbles.
import { serve, openPage } from './lib.mjs';
const server = await serve();
const { browser, page, errors } = await openPage(server.url + '/index.html', {
  viewport: { width: 412, height: 892 }, hasTouch: true, isMobile: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failed++; };
await page.waitForFunction(() => window.bubbloop); await page.evaluate(() => window.bubbloop.engine.wake(window.bubbloop.project));
await page.waitForFunction(() => window.bubbloop && window.bubbloop.engine.ready);

// chop: six hits, 0.3 s apart
const chopped = await page.evaluate(async () => {
  const X = await import('/js/samples.js');
  const sr = 44100, x = new Float32Array(sr * 2);
  for (let h = 0; h < 6; h++) for (let i = 0; i < sr * 0.2; i++) x[Math.floor(h * 0.3 * sr) + i] = (Math.random() * 2 - 1) * Math.exp(-i / 1500) * 0.7 + Math.sin(i / 8) * Math.exp(-i / 3000) * 0.3;
  const one = new Float32Array(sr * 3); for (let i = 0; i < one.length; i++) one[i] = 0.3 * Math.sin(2 * Math.PI * 220 * i / sr);
  return { hits: X.chop(x, sr).length, held: X.chop(one, sr).length };
});
check(chopped.hits === 6, `a file with six hits chops into six slices (${chopped.hits})`);
check(chopped.held === 8, `a long held sound is cut into even pieces (${chopped.held})`);

// make the melody a kit-mode sampler and hold an empty bubble
await page.evaluate(() => {
  const b = window.bubbloop, t = b.project.tracks.find((x) => x.role === 'melody');
  t.inst = 'sampler'; t.smp = { mode: 'kit', key: null, kit: {} };
  document.querySelector(`.pod[data-track="${t.id}"]`).click();
});
check((await page.locator('#grid .cell[data-r="0"][data-c="0"] .lbl').innerText()) === 'hold', 'empty kit bubbles say "hold"');
const box = await page.locator('#grid .cell[data-r="0"][data-c="0"]').boundingBox();
const result = await page.evaluate(async ([x, y]) => {
  const el = document.elementFromPoint(x, y);
  const fire = (type) => el.dispatchEvent(new PointerEvent(type, { pointerId: 41, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  fire('pointerdown');
  await new Promise((r) => setTimeout(r, 300));
  const recording = el.classList.contains('rec');
  await new Promise((r) => setTimeout(r, 900));
  fire('pointerup');
  await new Promise((r) => setTimeout(r, 800));
  const t = window.bubbloop.project.tracks.find((q) => q.role === 'melody');
  return { recording, filled: !!t.smp.kit[0], still: el.classList.contains('rec') };
}, [box.x + box.width / 2, box.y + box.height / 2]);
check(result.recording, 'holding an empty bubble records (it pulses red)');
check(result.filled && !result.still, 'letting go keeps the sound in that bubble');
check((await page.locator('#grid .cell[data-r="0"][data-c="0"] .lbl').innerText()).startsWith('Pad'), 'the bubble now shows its sound');

// recording over a click, or over the beat (for headphones)
const backed = await page.evaluate(async () => {
  const b = window.bubbloop, e = b.engine, g = e.g, real = g.click.bind(g);
  let clicks = 0; g.click = (t, a) => { clicks++; return real(t, a); };
  const hold = async (c, during) => {
    const el = document.querySelector(`#grid .cell[data-r="1"][data-c="${c}"]`), r = el.getBoundingClientRect();
    const fire = (type) => el.dispatchEvent(new PointerEvent(type, { pointerId: 50 + c, pointerType: 'touch', isPrimary: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true, cancelable: true }));
    fire('pointerdown'); await new Promise((ok) => setTimeout(ok, 1500));
    const mid = during(); fire('pointerup'); await new Promise((ok) => setTimeout(ok, 600));
    return mid;
  };
  b.settings.recWith = 'click'; b.project.bpm = 120;
  const clickMid = await hold(0, () => ({ clicks, playing: e.playing }));
  const after = clicks;
  await new Promise((ok) => setTimeout(ok, 600));
  b.settings.recWith = 'beat';
  const beatMid = await hold(1, () => e.playing);
  const t = b.project.tracks.find((q) => q.role === 'melody');
  return { clickMid, stopped: clicks === after, beatMid, beatAfter: e.playing, filled: !!t.smp.kit[5] && !!t.smp.kit[6] };
});
check(backed.clickMid.clicks >= 2 && !backed.clickMid.playing && backed.stopped, `"Click": a click plays while you record (${backed.clickMid.clicks} in 1.5 s at 120 bpm), and stops after`);
check(backed.beatMid && !backed.beatAfter && backed.filled, '"Beat": the loop plays while you record, and stops after; both sounds kept');
await page.evaluate(() => { window.bubbloop.focus = { r: 0, c: 0 }; });
await page.locator('#grid .cell[data-r="0"][data-c="0"]').dispatchEvent('pointerdown', { pointerId: 70, pointerType: 'touch', isPrimary: true, bubbles: true });
await page.waitForSelector('[data-recwith]', { timeout: 3000 });
await page.locator('#grid .cell[data-r="0"][data-c="0"]').dispatchEvent('pointerup', { pointerId: 70, pointerType: 'touch', isPrimary: true, bubbles: true }).catch(() => {});
await page.click('[data-recwith="click"]');
check(await page.evaluate(() => window.bubbloop.settings.recWith === 'click' && document.querySelector('[data-recwith="click"]').classList.contains('on') && /headphones/.test(document.getElementById('sheet').textContent)),
  'the sampler menu has the choice: Quiet · Click · Beat (with a headphones note)');

check(errors.length === 0, 'no page errors ' + errors.join(' | '));
await browser.close(); server.close();
console.log(failed ? `${failed} failed` : 'all kit checks passed'); process.exit(failed ? 1 : 0);
