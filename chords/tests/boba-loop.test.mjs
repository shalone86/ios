// Boba → Cozy → back: a Boba loop (D minor, 2 bars) goes to Cozy as its beat;
// a take over it comes back into the same song and section as new tracks
// of notes on Boba's grid (the section grows to the take's 4 bars).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOTS = { chords: path.resolve(here, '../web'), boba: path.resolve(here, '../../bubbloop/web'), pop: path.resolve(here, "../../pop/web") };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = http.createServer((q, s) => {
  const u = decodeURIComponent(new URL(q.url, 'http://x').pathname), m = /^\/(chords|boba|pop)(\/.*)?$/.exec(u);
  if (!m) { s.writeHead(404); s.end(); return; }
  let rel = m[2] || '/'; if (rel.endsWith('/')) rel += 'index.html';
  const f = path.join(ROOTS[m[1]], rel);
  if (!f.startsWith(ROOTS[m[1]]) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(s);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const require = createRequire(import.meta.url);
let pw; for (const id of ['playwright', '/opt/node-tools/node_modules/playwright']) { try { pw = require(id); break; } catch (e) { /* next */ } }

const browser = await pw.chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 400, height: 860 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
const page = await context.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
let failed = 0; const check = (ok, m) => { console.log((ok ? '  ok   ' : '  FAIL ') + m); if (!ok) failed++; };

// Cozy has a take of its own already (another beat, another key)
await page.goto(`${base}/chords/`);
await page.evaluate(() => localStorage.setItem('cozy.take', JSON.stringify({ v: 1, bpm: 84, beat: 'cozy', dur: 11.43, bars: 4, ev: [{ t: 0, k: 'c', i: 0, ch: { root: 0, shape: 'maj', label: 'C' }, n: [60, 64, 67], v: 'omni' }] })));
// a Boba song in D minor at 92 bpm, its first loop 2 bars long
await page.goto(`${base}/boba/`);
await page.waitForFunction(() => window.bubbloop && window.bubbloop.project);
const songId = await page.evaluate(async () => {
  const S = await import('/boba/js/state.js');
  const p = S.demoProject(); p.key = 2; p.scale = 'minor'; p.bpm = 92; p.cur = 0;
  S.setBars(p, 0, 2); S.saveProject(p);
  const { openProject } = await import('/boba/js/ui/app.js'); await openProject(p);
  return p.id;
});
const before = await page.evaluate(() => { const p = window.bubbloop.project; return { id: p.id, tracks: p.tracks.length, bars: p.sections[0].bars, ev: p.sections[0].ev[p.tracks[0].id].length }; });
check(before.id === songId && before.bars === 2, 'a 2-bar Boba loop in D minor');
await page.evaluate(async () => {
  const { openSheets } = await import('/boba/js/ui/sheets.js'), { selectTrack } = await import('/boba/js/ui/app.js');
  selectTrack(window.bubbloop.project.tracks.find((t) => t.role === 'pads').id);
  document.querySelector('[data-tool="chord"]').click();
});
const btn = page.locator('[data-sister="chords"]');
check(await btn.isVisible(), 'a chords track\'s Chords menu starts with "Add chords in Cozy Chords"');
await btn.click();
await page.waitForURL(/\/chords\//, { timeout: 60000 }).catch(async () => console.log('stuck:', await page.evaluate(() => document.getElementById('toast') && document.getElementById('toast').textContent), errors));
await page.waitForFunction(() => window.cozy && document.getElementById('toboba'), null, { timeout: 30000 });
const cozy = await page.evaluate(async () => {
  const c = window.cozy, { beatOf } = await import('/chords/js/engine.js'), B = beatOf(c.S.beat);
  return { cleared: c.take === null && localStorage.getItem('cozy.take') === 'null', chip: document.getElementById('beat').textContent, bpmHidden: document.getElementById('bpm').hidden, beat: c.S.beat, key: c.S.key, mode: c.S.mode, bpm: c.S.bpm, bars: c.S.bars, dur: B.backing && B.backing.buf.duration, label: document.getElementById('key').textContent, url: location.search };
});
const loopDur = 2 * 4 * 60 / 92;
check(cozy.beat.startsWith('boba:') && cozy.key === 2 && cozy.mode === 'minor' && cozy.bpm === 92 && cozy.label === 'D minor' && cozy.url === '',
  `Cozy opens in the song's key and tempo with Boba's loop as its beat (${cozy.label}, ${cozy.bpm} bpm)`);
check(cozy.cleared, 'the take Cozy had is cleared for the Boba loop');
check(cozy.chip === 'Boba A' && cozy.bpmHidden, `the Beat chip says ${cozy.chip}; the tempo chip steps aside (the loop keeps its tempo)`);
check(Math.abs(cozy.dur - loopDur) < 0.002 && cozy.bars === 4, `the loop is exactly 2 bars long (${cozy.dur.toFixed(3)} s), takes are 4 bars`);
// it sounds, and a take starts at the top of the loop
const live = await page.evaluate(async () => {
  const c = window.cozy; await c.start(); const e = c.eng;
  const an = e.ctx.createAnalyser(); an.fftSize = 2048; e.mix.limit.connect(an);
  e.play(); const d = new Float32Array(2048); let peak = 0;
  for (let k = 0; k < 30; k++) { await new Promise((r) => setTimeout(r, 50)); an.getFloatTimeDomainData(d); for (const x of d) peak = Math.max(peak, Math.abs(x)); }
  await new Promise((r) => setTimeout(r, 1200));     // into the loop's second bar
  const start = e.record({ bars: 4 }), loop = 2 * 4 * 60 / 92;
  const phase = ((start - e.t0) / loop) % 1;
  e.stop(); e.rec = null;
  return { peak, phase: Math.min(phase, 1 - phase) };
});
check(live.peak > 0.05, `Boba's loop plays in Cozy (peak ${live.peak.toFixed(2)})`);
check(live.phase < 0.001, 'a take started mid-loop waits for the top of the loop, so it lines up');
// a take: D minor (mug 1) for two bars, then G minor (mug 4)
const sent = await page.evaluate(async () => {
  const c = window.cozy, { chordsOf, chordNotes } = await import('/chords/js/theory.js');
  const ch = chordsOf(c.S.key, c.S.mode, {}), bar = 4 * 60 / 92;
  const ev = [0, 3].map((i, k) => ({ t: k * 2 * bar, k: 'c', i, ch: { root: ch[i].root, shape: ch[i].shape, label: ch[i].label }, n: chordNotes(ch[i]), v: 'omni' }));
  c.take = { v: 1, bpm: 92, beat: c.S.beat, dur: 4 * bar, bars: 4, ev };
  return { notes: ev.map((e) => e.n), labels: ev.map((e) => e.ch.label) };
});
await Promise.all([page.waitForURL(/\/boba\//, { timeout: 60000 }), page.click('#toboba')]);
await page.waitForFunction(() => window.bubbloop && window.bubbloop.project, null, { timeout: 30000 });
await page.waitForTimeout(800);
const back = await page.evaluate(async () => {
  const b = window.bubbloop, p = b.project, { cellNotes } = await import('/boba/js/theory.js'), { getSample } = await import('/boba/js/samples.js');
  const added = p.tracks.filter((t) => t.name.startsWith('Cozy'));
  const t = added[0], ev = t ? p.sections[0].ev[t.id] : [];
  const at = (tick) => ev.filter((e) => e.t === tick).map((e) => cellNotes(p, t, e.r, e.c, e.ch, e.a || 0)).flat().sort((a, b) => a - b);
  return { id: p.id, cur: p.cur, bars: p.sections[0].bars, names: added.map((x) => x.name).join(), first: at(0), second: at(2 * 384), focus: b.trackId === (t && t.id), sound: !!(t && getSample(t.smp.key)),
    drumsRepeated: p.sections[0].ev[p.tracks[0].id].length, others: p.sections.slice(1).every((s) => (s.ev[t.id] || []).length === 0), url: location.search, kept: localStorage.getItem('cozy.boba') };
});
check(back.id === songId && back.cur === 0 && back.url === '', 'back in the same Boba song and loop');
check(back.names === 'Cozy Chords' && back.focus && back.sound, `the take is a new track with its sound (${back.names})`);
check(back.bars === 4 && back.drumsRepeated === before.ev * 2, `the loop grew to the take's 4 bars, repeating what was there (${back.drumsRepeated} drum notes, was ${before.ev})`);
check(back.first.join() === sent.notes[0].join() && back.second.join() === sent.notes[1].join(), `the chords are real chords on Boba's grid, one bubble each: ${sent.labels.join(' then ')} (${back.first} / ${back.second})`);
check(back.others && back.kept === 'null', 'only that loop gets them, and Cozy forgets the trip');
check(errors.length === 0, 'no page errors ' + errors.join(' | '));
await browser.close(); server.close();
console.log(failed ? `${failed} failed` : 'all Boba-loop checks passed');
process.exit(failed ? 1 : 0);
