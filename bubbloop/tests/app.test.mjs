// End-to-end test of the app in headless Chromium at phone size: play
// bubbles, record a loop, drop in a groove, build a song, export files.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { serve, openPage, OUT, measureLufs } from './lib.mjs';

const server = await serve();
const { browser, context, page, errors } = await openPage(server.url + '/index.html', {
  viewport: { width: 412, height: 892 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, acceptDownloads: true,
});
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (f.startsWith('export-')) fs.rmSync(path.join(OUT, f));
let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failed++; };
const shot = (n) => page.screenshot({ path: path.join(OUT, `app-${n}.png`) });
const wait = (ms) => page.waitForTimeout(ms);
const state = (fn) => page.evaluate(fn);

// Press and hold a bubble with a real pointer sequence.
async function tap(r, c, holdMs = 90) {
  const box = await page.locator(`#grid .cell[data-r="${r}"][data-c="${c}"]`).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.evaluate(([x, y, holdMs]) => new Promise((done) => {
    const el = document.elementFromPoint(x, y);
    const id = 100 + Math.floor(Math.random() * 1e6);
    const fire = (type) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true, isPrimary: true }));
    fire('pointerdown');
    setTimeout(() => { fire('pointerup'); done(); }, holdMs);
  }), [x, y, holdMs]);
}
// DOM click: sheets slide in, so there is no stable geometry to aim at
const click = async (sel) => { await page.waitForSelector(sel, { state: 'attached', timeout: 10000 }); await page.locator(sel).first().evaluate((el) => el.click()); };

console.log('Start');
await page.waitForFunction(() => window.bubbloop); await wait(600);
check(!(await page.locator('#splash').isVisible()) && await page.evaluate(() => getComputedStyle(document.querySelector('#grid .cell.root .orb')).animationName) === 'bb-glow',
  'first visit: no start screen, the root bubbles glow');
await page.locator('#grid .cell.root').first().dispatchEvent('pointerdown', { pointerId: 3, isPrimary: true, bubbles: true });
await page.locator('#grid .cell.root').first().dispatchEvent('pointerup', { pointerId: 3, isPrimary: true, bubbles: true });
await page.waitForFunction(() => window.bubbloop && window.bubbloop.engine.ready, null, { timeout: 15000 });
check(true, 'audio engine wakes up');
check(await page.locator('#grid .cell').count() === 25, '25 bubbles on the grid');

console.log('Jam');
await tap(1, 0); await tap(1, 2); await tap(2, 4);
check(await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId].length) === 0, 'jamming without record leaves the loop empty');

console.log('Mashing every bubble at once');
{
  const res = await page.evaluate(async () => {
    const cells = [...document.querySelectorAll('#grid .cell')];
    const fire = (el, type, id, primary) => {
      const b = el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: primary, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, bubbles: true, cancelable: true }));
    };
    // ten fingers land; only some lifts get reported, like a mash on an iPad
    for (let i = 0; i < 10; i++) fire(cells[(i * 7) % 25], 'pointerdown', 500 + i, i === 0);
    for (let i = 0; i < 10; i += 3) fire(cells[(i * 7) % 25], 'pointerup', 500 + i, i === 0);
    // a finger id reused for a new touch without its old lift
    fire(cells[3], 'pointerdown', 504, false);
    await new Promise((r) => setTimeout(r, 50));
    const heldDuring = window.bubbloop.engine.held.size;
    // then a single, fresh tap
    fire(cells[12], 'pointerdown', 900, true);
    await new Promise((r) => setTimeout(r, 60));
    const heldTap = window.bubbloop.engine.held.size;
    fire(cells[12], 'pointerup', 900, true);
    await new Promise((r) => setTimeout(r, 60));
    return { heldDuring, heldTap, heldAfter: window.bubbloop.engine.held.size, lit: document.querySelectorAll('#grid .cell.on').length };
  });
  check(res.heldTap === 1, `after a mash, a fresh tap plays exactly one note (${res.heldTap} held; ${res.heldDuring} were stuck before it)`);
  check(res.heldAfter === 0 && res.lit === 0, `and nothing is left stuck when it lifts (${res.heldAfter} held, ${res.lit} lit)`);
}

console.log('Record a loop');
await state(() => { window.bubbloop.project.bpm = 150; window.bubbloop.engine.setBpm(150); });
await click('#btn-rec');
await wait(350);
check((await page.locator('#count').innerText()).trim().length > 0, 'count-in is showing');
await page.waitForFunction(() => { const p = window.bubbloop.engine.position(); return p && !p.countIn; }, null, { timeout: 8000 });
check(await state(() => window.bubbloop.engine.recording), 'recording after the count-in');
for (const [r, c] of [[1, 0], [1, 2], [1, 4], [2, 1]]) { await tap(r, c, 120); await wait(160); }
await shot('1-recording');
const recorded = await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId].map((e) => ({ ...e })));
check(recorded.length === 4, `four notes recorded (${recorded.length})`);
check(recorded.every((e) => e.t % 24 === 0), 'notes snapped to 16ths');
check(recorded.every((e) => e.d >= 12), 'held lengths captured');
// let it loop round once: nothing should be added by playback itself
await wait(3600);
check(await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId].length) === 4, 'loop plays back without duplicating notes');
check(await page.locator('#grid .cell.has').count() === 4, 'bubbles holding notes are badged');

console.log('Add drums while it loops');
await click('.pod[data-track]:nth-child(1)');
check(await page.locator('#grid .cell .lbl').first().innerText() === 'Rain', 'grid switches to the drum kit');
await tap(0, 0); await wait(200); await tap(0, 2);
const drumTrack = await state(() => window.bubbloop.trackId);
check(await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId].length) === 2, 'drum hits overdubbed on the same loop');
await click('#btn-rec');
check(!(await state(() => window.bubbloop.engine.recording)) && await state(() => window.bubbloop.engine.playing), 'record off, loop keeps playing');

console.log('Grooves, mute, undo');
await click('[data-tool="grooves"]');
await click('[data-groove="boombap"]');
await wait(300);
const grooveCount = await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId].length);
check(grooveCount === 30, `groove fills the 2-bar loop (${grooveCount} hits)`);
await shot('2-grooves');
await page.evaluate(() => document.getElementById('scrim').click());
await click(`[data-mute="${drumTrack}"]`);
check(await state(() => { const p = window.bubbloop.project; return !!p.sections[p.cur].mute[p.tracks[0].id]; }), 'drums muted from the pod, in this section only');
await click(`[data-mute="${drumTrack}"]`);
await click('#btn-undo');
check(await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId].length) === 2, 'undo brings back the hand-played drums');
await click('[data-tool="redo"]');
check(await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId].length) === 30, 'redo restores the groove');

console.log('Your own grooves');
await click('[data-tool="grooves"]');
await page.fill('#g-name', 'Test beat');
await click('#g-save');
check(await state(() => JSON.parse(localStorage.getItem('bubbloop.grooves'))[0].name === 'Test beat'), 'a loop can be kept as a groove');
await click('[data-tool="clear"]');
await click('[data-tool="grooves"]');
await click('[data-mine]');
check(await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId].length) === 30, 'and dropped back into a loop');
await page.evaluate(() => document.getElementById('scrim').click());

console.log('Steps and chords');
await click('[data-tool="steps"]');
await tap(1, 0);
await click('#steps .step[data-step="3"]');
check(await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId].some((e) => e.t === 72 && e.r === 1 && e.c === 0)), 'step editor adds a hit');
await shot('3-steps');
await click('[data-tool="steps"]');
await click('.pod[data-track]:nth-child(3)');
check(/C/.test(await page.locator('#grid .cell[data-r="0"][data-c="0"] .lbl').innerText()), 'pads show chord names');
await click('#btn-rec');
await wait(120);
await tap(1, 0, 300); await wait(200); await tap(1, 3, 300);
await click('#btn-rec');
const chordEv = await state(() => window.bubbloop.project.sections[0].ev[window.bubbloop.trackId]);
check(chordEv.length === 2 && chordEv.every((e) => e.ch === 'triad'), 'chord bubbles recorded as chords');
await shot('4-pads');

console.log('FX');
await click('.tab[data-view="fx"]');
await click('#btn-rec');
await wait(100);
const fxBox = await page.locator('.fx[data-fx="stutter"]').boundingBox();
await page.evaluate(([x, y]) => new Promise((done) => {
  const el = document.elementFromPoint(x, y);
  const fire = (type) => el.dispatchEvent(new PointerEvent(type, { pointerId: 77, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true }));
  fire('pointerdown'); setTimeout(() => { fire('pointerup'); done(); }, 400);
}), [fxBox.x + fxBox.width / 2, fxBox.y + fxBox.height / 2]);
await click('#btn-rec');
const fxLane = await state(() => window.bubbloop.project.sections[0].fx.map((e) => ({ ...e })));
check(fxLane.length === 1 && fxLane[0].k === 'stutter' && fxLane[0].p === 1, 'held FX recorded into the loop with its setting');
await shot('5-fx');

console.log('Menus do not leak into each other');
{
  const before = await state(() => window.bubbloop.project.tracks.map((t) => t.inst).join());
  await click('.tab[data-view="play"]');
  await click('.pod[data-track]:nth-child(4)');
  await click('[data-tool="inst"]');
  await click('[data-inst="kalimba"]');
  await page.evaluate(() => document.getElementById('scrim').click());
  await click('.pod[data-track]:nth-child(2)');
  await click('[data-tool="inst"]');
  await click('[data-inst="bassSynth"]');
  await page.evaluate(() => document.getElementById('scrim').click());
  const insts = await state(() => window.bubbloop.project.tracks.map((t) => t.inst));
  check(insts[3] === 'kalimba' && insts[1] === 'bassSynth' && insts[2] === before.split(',')[2], `changing one track's sound leaves the others alone (${insts.join()})`);
  await click('.pod.add');
  await click('[data-role="melody"]');
  const after = await state(() => window.bubbloop.project.tracks.map((t) => t.inst));
  check(after.length === 5 && after.slice(0, 4).join() === insts.join(), `adding a track adds exactly one and changes no other (${after.join()})`);
  const newId = await state(() => window.bubbloop.project.tracks[4].id);
  await state(() => window.bubbloop.project.tracks[4]).then(() => {});
  await page.evaluate((id) => window.bubbloop && document.querySelector(`.pod[data-track="${id}"]`).click(), newId);
  await click('.tab[data-view="mix"]');
  await click(`[data-mixmore="${newId}"]`);
  await click('[data-act="del"]'); await click('[data-act="del"]');
  const left = await state(() => window.bubbloop.project.tracks.map((t) => t.inst));
  check(left.join() === insts.join(), `removing it leaves the original four (${left.join()})`);
  await click('#btn-key');
  await click('[data-scale="minor"]'); await click('[data-key="9"]'); await click('[data-scale="hira"]');
  check(await state(() => window.bubbloop.project.scale === 'hira' && window.bubbloop.project.key === 9), 'key and scale changes stick');
  await click('[data-key="0"]'); await click('[data-scale="major"]');
  await page.evaluate(() => document.getElementById('scrim').click());
  // FX on one track only
  await click('.tab[data-view="fx"]');
  await click('[data-tool="fxtarget"]');
  check(/only/.test(await page.locator('[data-tool="fxtarget"]').innerText()), 'FX can be aimed at the current track');
  // a lock there is that track's alone: the whole mix shows no lock, and back on the track it does
  const pressLock = () => page.evaluate(() => { const el = document.querySelector('.fx [data-lock]'), b = el.getBoundingClientRect(); for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new PointerEvent(type, { pointerId: 91, pointerType: 'touch', isPrimary: true, clientX: b.left + 4, clientY: b.top + 4, bubbles: true, cancelable: true })); });
  await pressLock();
  const lockOne = await state(() => ({ keys: Object.keys(window.bubbloop.project.latch), tr: window.bubbloop.trackId, lit: document.querySelectorAll('.fx.latched').length }));
  await click('[data-tool="fxtarget"]');
  const litMix = await state(() => document.querySelectorAll('.fx.latched').length);
  await click('[data-tool="fxtarget"]');
  const litBack = await state(() => document.querySelectorAll('.fx.latched').length);
  await pressLock();
  const cleared = await state(() => Object.keys(window.bubbloop.project.latch).length);
  check(lockOne.keys.length === 1 && lockOne.keys[0].endsWith('@' + lockOne.tr) && lockOne.lit === 1 && litMix === 0 && litBack === 1 && cleared === 0,
    `locking an effect on one track keeps it on that track only (${lockOne.keys[0]}), not the whole mix; unlocking clears it`);
  await click('[data-tool="fxtarget"]');
  await click('.tab[data-view="play"]');
  await click('.pod[data-track]:nth-child(3)');
}

console.log('Sections and song mode');
await click('.tab[data-view="play"]');
await click('[data-sec="add"]');
await click('[data-new="copy"]');
await wait(200);
check(await state(() => window.bubbloop.project.sections.length) === 2, 'section B created from A');
await click('#btn-play');
check(!(await state(() => window.bubbloop.engine.playing)), 'stop');
await click('.tab[data-view="song"]');
await click('[data-song="build"]');
check(await state(() => window.bubbloop.project.song.length) === 2, 'song built from the sections');
const melodyId = await state(() => window.bubbloop.project.tracks[3].id);
await click(`[data-cell="0:${melodyId}"]`);
check(await state(() => !!window.bubbloop.project.song[0].off[window.bubbloop.project.tracks[3].id]), 'tapping a song bubble rests that track in the block');
// building the song leaves its first block selected, so the block tools are showing
await click('[data-tool="blk-rep"]');
check(await state(() => window.bubbloop.project.song[0].rep) === 4, 'block repeat cycles');
await click('[data-tool="blk-rep"]'); await click('[data-tool="blk-rep"]'); await click('[data-tool="blk-rep"]');
await shot('6-song');
await click('#btn-play');
await wait(500);
check(await state(() => window.bubbloop.engine.playing && window.bubbloop.engine.mode === 'song'), 'song mode plays');
await wait(1500);
await shot('7-song-playing');
// FX automation over the song: record while it plays, from the FX tab
await click('.tab[data-view="fx"]');
await click('#btn-rec');
await wait(150);
{
  const b = await page.locator('.fx[data-fx="filter"]').boundingBox();
  await page.evaluate(([x, y]) => new Promise((done) => {
    const el = document.elementFromPoint(x, y);
    const fire = (type) => el.dispatchEvent(new PointerEvent(type, { pointerId: 78, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true }));
    fire('pointerdown'); setTimeout(() => { fire('pointerup'); done(); }, 350);
  }), [b.x + b.width / 2, b.y + b.height / 2]);
}
check(await state(() => window.bubbloop.engine.mode === 'song' && window.bubbloop.project.song.some((b) => b.fx.some((f) => f.k === 'filter'))), 'FX recorded onto the song timeline from the FX tab');
await click('#btn-play');
await click('.tab[data-view="song"]');
// a long song: the view has to follow the block that is playing
await state(() => { const b = window.bubbloop; for (let i = 0; i < 12; i++) b.project.song.push({ sec: 0, rep: 1, off: {}, fx: [] }); b.engine.songFrom = 11; b.songSel = 11; });
await click('.tab[data-view="mix"]'); await click('.tab[data-view="song"]');
await click('#btn-play');
await page.waitForFunction(() => window.bubbloop.nowBlock >= 11, null, { timeout: 8000 });
await wait(700);
check(await state(() => { const m = document.querySelector('#songview .matrix').getBoundingClientRect(); const c = document.querySelector('#songview thead [data-col="' + window.bubbloop.nowBlock + '"]').getBoundingClientRect(); return c.left >= m.left && c.right <= m.right + 1; }), 'song view scrolls to follow the playing block');
check(await state(() => { const m = document.getElementById('sections').getBoundingClientRect(); const c = document.querySelector('#sections [data-block="' + window.bubbloop.nowBlock + '"]').getBoundingClientRect(); return c.left >= m.left - 1 && c.right <= m.right + 1; }), 'top strip follows it too');
await click('#btn-play');
await state(() => { const b = window.bubbloop; b.project.song.length = 2; b.engine.songFrom = 0; b.songSel = 0; });
await click('.tab[data-view="mix"]'); await click('.tab[data-view="song"]');

// Watch: the song plays on the bubbles, and Follow the action moves to the busiest track
await click('[data-tool="watch"]');
check(await state(() => !document.getElementById('grid').hidden && document.getElementById('songview').hidden && window.bubbloop.engine.mode === 'song'), 'Watch shows the bubbles in song mode');
{
  const busiest = await state(() => { const p = window.bubbloop.project, n = (t) => p.sections.reduce((a, s) => a + (s.ev[t.id] || []).length, 0); return [...p.tracks].filter((t) => !p.song[0].off[t.id]).sort((a, b) => n(b) - n(a))[0].id; });
  await state((id) => { window.bubbloop.trackId = id; }, busiest);
  await click(`.pod[data-track="${busiest}"]`);
  await state(() => { window.__lit = 0; new MutationObserver((ms) => { for (const m of ms) if (m.target.classList.contains('lit')) window.__lit++; }).observe(document.getElementById('grid'), { subtree: true, attributes: true, attributeFilter: ['class'] }); });
  await click('#btn-play');
  await page.waitForFunction(() => window.__lit > 2, null, { timeout: 8000 }).catch(() => {});
  check(await state(() => window.__lit) > 2, `the bubbles light up as the song plays (${await state(() => window.__lit)} flashes)`);
  // an empty track to start from: Follow moves off it to one that is playing
  const quiet = await state(() => { const p = window.bubbloop.project; return (p.tracks.find((t) => !p.sections.some((s) => (s.ev[t.id] || []).length)) || {}).id; });
  await click('[data-tool="follow"]');
  if (quiet) {
    await click(`.pod[data-track="${quiet}"]`);
    await page.waitForFunction((q) => window.bubbloop.trackId !== q, quiet, { timeout: 15000 }).catch(() => {});
    check(await state((q) => window.bubbloop.trackId !== q, quiet), 'Follow the action tours the tracks that are playing');
  } else check(await state(() => window.bubbloop.follow), 'Follow the action turns on');
  // it keeps touring: more than one track gets a turn
  await click('#btn-play'); await state(() => { window.bubbloop.engine.songFrom = 0; }); await click('#btn-play');
  await state(() => { window.__seen = new Set([window.bubbloop.trackId]); window.__tour = setInterval(() => window.__seen.add(window.bubbloop.trackId), 200); });
  await page.waitForFunction(() => window.__seen.size >= 3, null, { timeout: 16000 }).catch(() => {});
  const seen = await state(() => { clearInterval(window.__tour); return window.__seen.size; });
  check(seen >= 3, `the tour moves on every few bars (${seen} tracks watched)`);
  await shot('7b-watch');
  await click('#btn-play');
  await click('[data-tool="follow"]');
}
await click('[data-tool="watch-off"]');
check(await state(() => document.getElementById('grid').hidden && !document.getElementById('songview').hidden), 'back to the song table');

fs.writeFileSync(path.join(OUT, 'app-project.json'), await state(() => JSON.stringify(window.bubbloop.project, (k, v) => (k[0] === '_' ? undefined : v))));

console.log('Export');
async function exportAs(format, extra = async () => {}) {
  await click('#btn-export');
  await click(`[data-format="${format}"]`);
  await extra();
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), click('#x-go')]);
  const file = path.join(OUT, 'export-' + download.suggestedFilename().replace(/[^\w.-]+/g, '_'));
  await download.saveAs(file);
  await page.waitForSelector('#x-done', { timeout: 120000 });
  await click('#x-done');
  return file;
}
const probe = (file, entry) => String(execFileSync('ffprobe', ['-v', 'error', '-show_entries', entry, '-of', 'default=nw=1:nk=1', file])).trim();
const songSeconds = await state(() => { const p = window.bubbloop.project; return p.song.reduce((n, b) => n + p.sections[b.sec].bars * b.rep, 0) * 240 / p.bpm; });

const wav = await exportAs('wav');
await shot('8-export-done');
const wavDur = parseFloat(probe(wav, 'format=duration'));
check(probe(wav, 'stream=codec_name') === 'pcm_s16le', 'WAV is 16-bit PCM');
check(wavDur >= songSeconds && wavDur < songSeconds + 4.5, `WAV length covers the song plus tail (${wavDur.toFixed(2)}s for a ${songSeconds.toFixed(2)}s song)`);
const loud = measureLufs(wav);
check(Math.abs(loud.lufs - -11) < 1.5, `Pop master is comfortably loud: about -11 LUFS (ffmpeg says ${loud.lufs}, true peak ${loud.truePeak} dBTP)`);
check(loud.truePeak <= -0.9, 'true peak held under -1 dBTP');

const m4a = await exportAs('m4a');
check(probe(m4a, 'stream=codec_name') === 'alac', 'Apple Lossless file is ALAC');
// Each export renders the song afresh, and the browser's offline renderer is
// not bit-repeatable from one run to the next (stray differences sit around
// -60 dB), so compare the two files as audio rather than byte for byte.
// That the encoder itself is lossless is proven bit-for-bit in codec.test.mjs.
const pcm = (f) => execFileSync('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-i', f, '-f', 's16le', '-ac', '2', '-'], { maxBuffer: 1 << 29 });
{
  const a = pcm(wav), b = pcm(m4a);
  let worst = 0, sum = 0, n = 0;
  for (let i = 0; i + 1 < Math.min(a.length, b.length); i += 2, n++) {
    const d = Math.abs(a.readInt16LE(i) - b.readInt16LE(i));
    worst = Math.max(worst, d);
    sum += d * d;
  }
  const rmsDiff = Math.sqrt(sum / Math.max(1, n));
  check(a.length === b.length && rmsDiff < 3 && worst < 400,
    `Apple Lossless export matches the WAV export (difference ${rmsDiff.toFixed(2)} rms, ${worst} worst, of 32768)`);
}
console.log(`         sizes: wav ${(fs.statSync(wav).size / 1024).toFixed(0)} KB, m4a ${(fs.statSync(m4a).size / 1024).toFixed(0)} KB`);

const mp3 = await exportAs('mp3');
check(probe(mp3, 'stream=codec_name') === 'mp3', 'MP3 file is MP3');
check(Math.abs(parseFloat(probe(mp3, 'format=duration')) - wavDur) < 0.2, 'MP3 has the same length');

const mid = await exportAs('midi');
check(fs.readFileSync(mid).subarray(0, 4).toString() === 'MThd', 'MIDI file written');

const loop = await exportAs('wav', async () => { await click('[data-what="loop"]'); });
const loopDur = parseFloat(probe(loop, 'format=duration'));
const bars = await state(() => { const p = window.bubbloop.project; return p.sections[p.cur].bars * 240 / p.bpm; });
check(Math.abs(loopDur - bars) < 0.002, `a loop export is seamless on its own: exactly ${bars.toFixed(3)}s (${loopDur.toFixed(3)}s)`);
// every loop, each its own seamless file, in one zip
const zipped = await exportAs('wav', async () => { await click('[data-what="loops"]'); });
const inside = String(execFileSync('unzip', ['-Z1', zipped])).trim().split('\n');
const lens = await state(() => window.bubbloop.project.sections.map((sec) => sec.bars * 240 / window.bubbloop.project.bpm));
const durs = inside.map((n) => { const f = path.join(OUT, 'zip-' + n.replace(/[^\w.-]+/g, '_')); fs.writeFileSync(f, execFileSync('unzip', ['-p', zipped, n])); return parseFloat(probe(f, 'format=duration')); });
check(inside.length === lens.length && durs.every((d, i) => Math.abs(d - lens[i]) < 0.002), `All loops: a zip of ${inside.length} seamless loops (${inside.join(', ')})`);

await click('#btn-project');
check(await page.locator('[data-act="tour"]').count() === 1 && await page.locator('details.more [data-act="demo"]').count() === 1, 'the song menu: "Watch how it works" up top, the rest under More settings');
await click('[data-act="tour"]');
check(await page.locator('#tour').isVisible() && /media\/tutorial\.mp4$/.test(await page.locator('#tour-video').getAttribute('src')), 'the tutorial opens in a full-screen player');
await click('#tour-close');
check(!(await page.locator('#tour').isVisible()), 'and closes');
if (await page.locator('#sheet').isVisible()) await page.evaluate(() => document.getElementById('scrim').click());
check(fs.existsSync(new URL('../web/media/tutorial.mp4', import.meta.url)), 'the tutorial video is in the app');

console.log('Metronome');
await page.evaluate(() => document.getElementById('scrim') && !document.getElementById('scrim').hidden && document.getElementById('scrim').click());
const metro = await page.evaluate(async () => {
  const b = window.bubbloop, e = b.engine, g = e.g, real = g.click.bind(g), btn = document.getElementById('btn-metro');
  let clicks = 0; g.click = (t, a) => { clicks++; return real(t, a); };
  const listen = async () => { clicks = 0; e.play(); await new Promise((ok) => setTimeout(ok, 1300)); e.stop(); return clicks; };
  if (b.project.metro) btn.click();
  const off = await listen(), wasOff = !btn.classList.contains('on');
  btn.click();
  const on = await listen(), isOn = btn.classList.contains('on') && b.project.metro;
  btn.click();
  g.click = real;
  const S = await import('/js/state.js');
  const old = S.repair({ ...JSON.parse(JSON.stringify(b.project)), metro: true, mv: undefined });
  return { off, on, wasOff, isOn, oldSong: old.metro, newSong: S.newProject().metro };
});
check(metro.wasOff && metro.off === 0 && metro.isOn && metro.on >= 2, `the metronome button: off, no clicks; one tap, it clicks while the beat plays (${metro.on} in 1.3 s)`);
check(metro.oldSong === false && metro.newSong === false, 'older songs keep sounding as they did (no click while playing), new ones start with it off');

console.log('Solo');
await page.click('[data-view="mix"]');
await page.waitForTimeout(300);
const solo = await page.evaluate(async () => {
  const b = window.bubbloop, e = b.engine, p = b.project, [a, z] = p.tracks;
  const heard = () => p.tracks.filter((t) => !e.g.mutedIds.has(t.id)).map((t) => t.id);
  const tap = (id) => document.querySelector(`[data-mixsolo="${id}"]`).click();
  tap(a.id);
  const one = heard(), lit = document.querySelector(`[data-mixsolo="${a.id}"]`).classList.contains('on'), dim = document.querySelector(`[data-strip="${z.id}"]`).classList.contains('hushed');
  tap(z.id); const two = heard();
  tap(a.id); tap(z.id); const all = heard();
  return { one: one.join() === a.id && lit && dim, two: two.length === 2, all: all.length === p.tracks.filter((t) => !(p.sections[p.cur].mute || {})[t.id]).length, saved: 'solo' in p };
});
check(solo.one && solo.two && solo.all && !solo.saved, 'solo in the mixer: only the soloed tracks play, two can be soloed, tapping again brings everything back, and it is not saved with the song');
await page.screenshot({ path: '/tmp/boba-solo.png' });
await page.click('[data-view="play"]');

console.log('Drum sounds');
const flav = await page.evaluate(async () => {
  const b = window.bubbloop, p = b.project, t = p.tracks.find((x) => x.role === 'drums');
  const { openSheets } = await import('/js/ui/sheets.js'), X = await import('/js/samples.js');
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const { selectTrack } = await import('/js/ui/app.js'); selectTrack(t.id); await wait(100);
  const label0 = document.querySelector('[data-tool="drumsound"]').textContent;
  document.querySelector('[data-tool="drumsound"]').click();
  for (let k = 0; k < 40 && !document.querySelector('[data-snd="lime"]'); k++) await wait(50);
  const b1 = document.querySelector('[data-snd="lime"]'); b1.click();
  for (let k = 0; k < 200 && b1.disabled; k++) await wait(50);
  let peak = 0; for (const id of Object.values(t.smp.kit)) for (const v of X.getSample(id).buffer.getChannelData(0)) peak = Math.max(peak, Math.abs(v));
  const out = { label0, inst: t.inst, flavor: t.flavor, n: Object.keys(t.smp.kit).length, peak, boom: X.getSample(t.smp.kit[0]).name, chip: (document.querySelector('[data-tool="drumsound"]') || {}).textContent };
  document.querySelector('[data-snd="boba"]').click(); await wait(100);
  out.back = t.inst;
  document.getElementById('scrim').click();
  return out;
});
check(flav.label0 === 'Sounds: Boba kit ▾', 'a drum track shows its Sounds right on the main page');
check(flav.inst === 'sampler' && flav.flavor === 'lime' && flav.n >= 12 && Math.abs(flav.peak - 0.9) < 0.02 && /Lime/.test(flav.boom) && flav.chip === 'Sounds: Lime ▾' && flav.back === 'drums',
  `a drum track can play a Pop Pads flavor (${flav.n} drums, ${flav.boom} on Boom, peak ${flav.peak.toFixed(2)}) and go back to Boba's kit`);
check(fs.readFileSync(new URL('../web/js/popkits.js', import.meta.url), 'utf8') === fs.readFileSync(new URL('../../pop/web/js/kits.js', import.meta.url), 'utf8'), 'the flavors are the same recipes as Pop Pads (popkits.js matches its kits.js)');

console.log('Persistence');
await state(() => window.bubbloopPause());       // leaving the app saves at once
await wait(300);
const saved = await state(() => JSON.parse(localStorage.getItem('bubbloop.p.' + window.bubbloop.project.id)));
check(saved && saved.song.length === 2 && saved.sections.length === 2, 'song autosaved');
check(!JSON.stringify(saved).includes('"_p"'), 'no scratch fields in the save');
await page.reload();
check(await page.evaluate(() => getComputedStyle(document.querySelector('#grid .cell.root .orb')).animationName) === 'none', 'coming back: no glow');
await page.evaluate(() => window.bubbloop.engine.wake(window.bubbloop.project));
await page.waitForFunction(() => window.bubbloop && window.bubbloop.engine.ready);
check(await state(() => window.bubbloop.project.sections.length) === 2, 'song comes back after a restart');

console.log('Installable web app');
await page.waitForFunction(() => navigator.serviceWorker.controller || navigator.serviceWorker.ready.then(() => true), null, { timeout: 15000 });
await wait(1500);
await context.setOffline(true);
await page.reload();
await page.waitForFunction(() => window.bubbloop);
check(await page.locator('#grid .cell').count() === 25, 'opens with no connection once visited');
await context.setOffline(false);
check(execFileSync('node', [new URL('../tools/make-web.mjs', import.meta.url).pathname, '--check']).toString().includes('up to date'), 'offline file list is current');

check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall app checks passed');
process.exit(failed ? 1 : 0);
