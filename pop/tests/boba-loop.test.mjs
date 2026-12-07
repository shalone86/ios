// Boba → Pop Pads → back: a Boba drum track's loop (2 bars, 92 bpm) plays in
// Pop Pads without those drums; the beat made there comes back into the same
// song and loop as a new drum track, and the old drums nap in that loop.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOTS = { pop: path.resolve(here, '../web'), boba: path.resolve(here, '../../bubbloop/web') };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = http.createServer((q, s) => {
  const u = decodeURIComponent(new URL(q.url, 'http://x').pathname), m = /^\/(pop|boba)(\/.*)?$/.exec(u);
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
const context = await browser.newContext({ viewport: { width: 412, height: 860 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
const page = await context.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
let failed = 0; const check = (ok, m) => { console.log((ok ? '  ok   ' : '  FAIL ') + m); if (!ok) failed++; };

// Pop Pads has a beat of its own already (it should come back with ↶)
await page.goto(`${base}/pop/`);
await page.evaluate(() => { const s = window.popPads.song; s.patterns[0][3] = 0xffff; localStorage.setItem('poppads.song', JSON.stringify(s)); });
await page.waitForTimeout(500);
// a Boba song in D minor at 92 bpm, its first loop 2 bars long
await page.goto(`${base}/boba/`);
await page.waitForFunction(() => window.bubbloop && window.bubbloop.project);
const before = await page.evaluate(async () => {
  const S = await import('/boba/js/state.js'), { openProject } = await import('/boba/js/ui/app.js');
  const p = S.demoProject(); p.key = 2; p.scale = 'minor'; p.bpm = 92; p.cur = 0;
  S.setBars(p, 0, 2); S.saveProject(p); await openProject(p);
  const { selectTrack } = await import('/boba/js/ui/app.js');
  selectTrack(p.tracks.find((t) => t.role === 'drums').id);
  document.querySelector('[data-tool="grooves"]').click();
  return { id: p.id, tracks: p.tracks.length, drums: p.tracks.find((t) => t.role === 'drums').id };
});
const btn = page.locator('[data-sister="pop"]');
check(await btn.isVisible(), 'a drum track\'s Grooves menu starts with "Make the beat in Pop Pads"');
await btn.click();
await page.waitForURL(/\/pop\//, { timeout: 60000 });
await page.waitForFunction(() => window.popPads && document.getElementById('toboba'), null, { timeout: 30000 });
const pop = await page.evaluate(async () => {
  const P = window.popPads, s = P.song;
  await P.start(); const e = P.eng;
  e.play(); await new Promise((r) => setTimeout(r, 400));
  const playing = e.backing && e.backing.playing.length, dur = e.backing && e.backing.buf.duration;
  e.stop();
  return { tune: s.tune, bpm: s.bpm, empty: s.patterns.every((p) => p.every((x) => !x)), playing, dur, url: location.search, bpmChip: document.getElementById('bpm').textContent };
});
check(pop.bpm === 92 && pop.empty && pop.url === '', `Pop Pads opens fresh at Boba's tempo (${pop.bpm} bpm)`);
check(pop.playing === 1 && Math.abs(pop.dur - 2 * 4 * 60 / 92) < 0.002, `Boba's 2-bar loop plays under the pattern (${pop.dur.toFixed(3)} s)`);

const undo = await page.evaluate(async () => { document.getElementById('undo').click(); await new Promise((r) => setTimeout(r, 300)); const had = window.popPads.song.patterns[0][3] === 0xffff; document.getElementById('undo').click(); return had; });
// ↶ goes back to the old beats; redo isn't a thing, so put the fresh start back by hand
await page.evaluate(() => { const s = window.popPads.song; s.patterns.forEach((p) => p.fill(0)); s.bpm = 92; s.tune = 2; });
check(undo, 'one tap of ↶ brings back the beats Pop Pads had before');
// a beat: kick on 1 and 3, snare on 2 and 4 (Lime)
await page.evaluate(async () => {
  const s = window.popPads.song; s.kit = 'lime'; await window.popPads.eng.setKit('lime');
  s.patterns[0][0] = 1 | (1 << 8); s.patterns[0][2] = (1 << 4) | (1 << 12); s.chain = [0]; s.cur = 0;
  s.patterns[0][1] = 1;      // the bass pad, on its root
});
const tuned = pop.tune;
check(tuned === 2, `in a D minor song, the bass, chord and lead pads move to D (${tuned} semitones up)`);
await page.click('#toboba');
await page.waitForURL(/\/boba\//, { timeout: 60000 });
await page.waitForFunction(() => window.bubbloop && window.bubbloop.project, null, { timeout: 30000 });
await page.waitForTimeout(800);
const back = await page.evaluate(async () => {
  const b = window.bubbloop, p = b.project, S = await import('/boba/js/state.js');
  const t = p.tracks.find((x) => x.name.startsWith('Pop') && x.role === 'drums'), ev = t ? p.sections[0].ev[t.id] : [];
  const { cellNotes } = await import('/boba/js/theory.js'), bt = p.tracks.find((x) => x.name.startsWith('Pop') && x.role === 'bass');
  const bass = bt ? p.sections[0].ev[bt.id].map((e) => cellNotes(p, bt, e.r, e.c, e.ch, e.a || 0)[0]).join() : '';
  return { bass, id: p.id, tracks: p.tracks.length, name: t && t.name, role: t && t.role, bars: p.sections[0].bars, n: ev.length, bar2: ev.filter((e) => e.t >= 384).length, focus: b.trackId === (t && t.id),
    oldAsleep: S.isMuted(p, p.tracks[0], 0), oldAwakeElsewhere: p.sections.length < 2 || !S.isMuted(p, p.tracks[0], 1), url: location.search, trip: localStorage.getItem('poppads.boba') };
});
check(back.id === before.id && back.url === '' && back.tracks === before.tracks + 2, 'back in the same Boba song with two new tracks (drums and bass)');
check(back.bass === '38,38', `the bass comes back as D, on Boba's grid (${back.bass})`);
check(back.name === 'Pop Lime drums' && back.role === 'drums' && back.focus, `the beat is a real drum track (${back.name})`);
check(back.bars === 2 && back.n === 8 && back.bar2 === 4, `the 1-bar pattern fills the 2-bar loop (${back.n} hits)`);
check(back.oldAsleep && back.oldAwakeElsewhere && back.trip === null, 'the old drums nap in that loop only, and Pop forgets the trip');
check(errors.length === 0, 'no page errors ' + errors.join(' | '));
await browser.close(); server.close();
console.log(failed ? `${failed} failed` : 'all Boba-loop checks passed');
process.exit(failed ? 1 : 0);
