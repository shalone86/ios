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

// keep it in time: a count-in, one pass of the loop, kept whole on the first beat
await page.evaluate(() => { const b = window.bubbloop; b.settings.recWith = 'beat'; b.project.bpm = 160; b.project.sections[b.project.cur].bars = 1; b.focus = { r: 2, c: 2 }; });
await page.evaluate(async () => { const b = window.bubbloop; (await import('/js/ui/sheets.js')).openSheets.sampler(b.project.tracks.find((q) => q.role === 'melody')); });
await page.waitForSelector('[data-set-intime]', { timeout: 5000 });
await page.click('[data-set-intime]');
check(await page.evaluate(() => /one pass of the loop \(1 bars?\)/.test(document.getElementById('sheet').textContent)), 'the sampler offers "Keep it in time" when recording over a click or the beat');
await page.click('#s-rec');
const mid = await page.evaluate(async () => { await new Promise((ok) => setTimeout(ok, 1000)); return { playing: window.bubbloop.engine.playing, btn: document.getElementById('s-rec').textContent }; });
await page.waitForFunction(() => { const b = window.bubbloop, t = b.project.tracks.find((q) => q.role === 'melody'); return !!t.smp.kit[12]; }, null, { timeout: 15000 });
const timed = await page.evaluate(async () => {
  const b = window.bubbloop, t = b.project.tracks.find((q) => q.role === 'melody'), X = await import('/js/samples.js');
  const s = X.getSample(t.smp.kit[12]), ev = b.project.sections[b.project.cur].ev[t.id].filter((x) => x.r === 2 && x.c === 2);
  return { secs: s.buffer.duration, ev, playing: b.engine.playing };
});
check(mid.playing && mid.btn === 'Stop', 'the loop plays (after its count-in) while the take records');
check(Math.abs(timed.secs - 1.5) < 0.01 && timed.ev.length === 1 && timed.ev[0].t === 0 && timed.ev[0].d === 384 && !timed.playing,
  `the take is exactly one pass (${timed.secs.toFixed(3)} s of a 1-bar loop at 160 bpm), on the first beat, and the loop stops after`);

// in step: with the app's own sound looped back as the microphone, a blip a
// quarter second into the loop lands a quarter second into the take
const onset = await page.evaluate(async () => {
  const b = window.bubbloop, e = b.engine, ctx = e.ctx, t = b.project.tracks.find((q) => q.role === 'melody');
  const dest = ctx.createMediaStreamDestination();
  navigator.mediaDevices.getUserMedia = async () => dest.stream;
  b.focus = { r: 2, c: 3 };
  const S = await import('/js/ui/sheets.js'); S.openSheets.sampler(t);
  document.getElementById('s-rec').click();
  while (!e.playing) await new Promise((ok) => setTimeout(ok, 20));
  const at = e.timeAt(0) + 0.25, o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = 1000; g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(0.8, at); g.gain.setValueAtTime(0, at + 0.05);
  o.connect(g).connect(dest); o.start();
  while (!t.smp.kit[13]) await new Promise((ok) => setTimeout(ok, 50));
  o.stop();
  const X = await import('/js/samples.js'), d = X.getSample(t.smp.kit[13]).buffer.getChannelData(0);
  let i = 0; while (i < d.length && Math.abs(d[i]) < 0.2) i++;
  return { at: i / X.getSample(t.smp.kit[13]).buffer.sampleRate, lat: e.latency() };
});
// (looped back, the sound skips the speaker, so it should land early by the speaker's delay)
check(Math.abs(onset.at - (0.25 - onset.lat)) < 0.02, `in step: a sound 0.25 s into the loop lands within ${Math.abs((onset.at - 0.25 + onset.lat) * 1000).toFixed(0)} ms of its place in the take (speaker delay ${(onset.lat * 1000).toFixed(0)} ms allowed for)`);

check(errors.length === 0, 'no page errors ' + errors.join(' | '));
await browser.close(); server.close();
console.log(failed ? `${failed} failed` : 'all kit checks passed'); process.exit(failed ? 1 : 0);
