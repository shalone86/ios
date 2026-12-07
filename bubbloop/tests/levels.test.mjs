// FX levels: Squish and Crunch gentle to strong, and Sleepy's yawn (25% slower)
// and zoomies (25% faster) next to its tape stop.
import { serve, openPage } from './lib.mjs';

const server = await serve();
const { browser, page, errors } = await openPage(server.url + '/blank.html');
let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failed++; };

const r = await page.evaluate(async () => {
  const S = await import('/js/state.js');
  const { buildGraph, FX } = await import('/js/graph.js');
  const { getKit } = await import('/js/drums.js');
  const { scheduleRange, loopSegments } = await import('/js/seq.js');
  const SR = 44100, LEN = 4;
  // drums: a house beat; tone: one long organ C4 (261.6 Hz), nothing else
  const make = (what) => {
    const p = S.newProject('lv'); p.bpm = 120; p.master = 'raw';
    const [dr, ba, pa, me] = p.tracks;
    for (const t of p.tracks) { t.rev = 0; t.dly = 0; }
    if (what === 'drums') S.applyPattern(p, 0, dr.id, 'house');
    else { pa.inst = 'organ'; p.sections[0].ev[pa.id] = [{ t: 0, d: 760, r: 1, c: 0, v: 0.8 }]; }
    p.swing = 0;
    return p;
  };
  async function render(what, k, z, at = 1, hold = 2) {
    const p = make(what), ctx = new OfflineAudioContext(1, SR * LEN, SR);
    const g = buildGraph(ctx, p, await getKit(SR, p.key), { offline: true, master: false });
    const spt = 60 / (p.bpm * 96);
    for (const seg of loopSegments(p, 0, 3)) scheduleRange(g, p, seg, 0, seg.len, (tk) => 0.02 + tk * spt);
    // one pause per moment (two at the same time would never resume): the 16ths, and the hit
    const jobs = new Map(), add = (t, f) => { const q = Math.round(t * SR / 128) * 128 / SR; (jobs.get(q) || jobs.set(q, []).get(q)).push(f); };
    for (let i = 0; i < LEN * 8; i++) add(i / 8, () => g.rack.tick(i, i / 8, 0.125));
    if (k) { add(at, () => g.rack.on(k, z, ctx.currentTime)); add(at + hold, () => g.rack.off(k, ctx.currentTime)); }
    for (const [t, fs] of jobs) if (t > 0) ctx.suspend(t).then(() => { fs.forEach((f) => f()); ctx.resume(); }); else fs.forEach((f) => f());
    return (await ctx.startRendering()).getChannelData(0);
  }
  const win = (x, a, b) => x.subarray(Math.floor(a * SR), Math.floor(b * SR));
  const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
  const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const power = (x, f) => {   // Goertzel
    const w = 2 * Math.PI * f / SR, c = 2 * Math.cos(w); let s1 = 0, s2 = 0;
    for (const v of x) { const s0 = v + c * s1 - s2; s2 = s1; s1 = s0; }
    return s1 * s1 + s2 * s2 - c * s1 * s2;
  };
  const zones = Object.fromEntries(FX.filter((f) => ['squish', 'crunch', 'tape'].includes(f.id)).map((f) => [f.id, f.zones]));
  // Squish: the drums' peaks pressed down more at each level (crest = peak / rms)
  const crest = [];
  for (const z of [null, 0, 1, 2]) { const x = win(await render('drums', z == null ? null : 'squish', z), 1.1, 2.9); crest.push(peak(x) / rms(x)); }
  // Crunch: further from the clean tone at each level, while about as loud
  const clean = win(await render('tone'), 1.1, 2.9), crunch = [];
  for (const z of [0, 1, 2]) {
    const x = win(await render('tone', 'crunch', z), 1.1, 2.9);
    // dirt: the share of the sound that is no longer the note itself (its fundamental)
    const fund = (y) => 2 * power(y, 261.63) / (y.length * y.length) / (rms(y) ** 2);
    crunch.push({ change: 1 - fund(x) / fund(clean), db: 20 * Math.log10(rms(x) / rms(clean)) });
  }
  // Sleepy: where the organ's note goes
  const pitch = async (z) => {
    const x = win(await render('tone', z == null ? null : 'tape', z, 1, 2.5), 1.6, 3.2);
    // energy in a band ±8 Hz round each (the turn-taking that bends the pitch spreads it a little)
    const band = (f) => { let e = 0; for (let d = -8; d <= 8; d += 0.5) e += power(x, f + d); return e; };
    const e = [0.75, 1, 1.25].map((m) => band(261.63 * m));
    return ['slow', 'same', 'fast'][e.indexOf(Math.max(...e))];
  };
  const tape = { clean: await pitch(null), yawn: await pitch(0), zoomies: await pitch(2) };
  // and back to the untouched sound after letting go
  const back = win(await render('tone', 'tape', 2, 0.5, 1), 2.2, 2.9), ref = win(clean, 1.1, 1.8);
  return { zones, crest, crunch, tape, backDb: 20 * Math.log10(rms(back) / rms(ref)) };
});
check(r.zones.squish.join() === 'pillow,squeeze,smoosh' && r.zones.crunch.join() === 'toasty,crispy,burnt' && r.zones.tape.join() === 'yawn,nap,zoomies', 'three levels each: Squish pillow · squeeze · smoosh, Crunch toasty · crispy · burnt, Sleepy yawn · nap · zoomies');
check(r.crest[1] < r.crest[0] && r.crest[2] < r.crest[1] && r.crest[3] < r.crest[2], `Squish presses the snare's slap harder at each level (crest ${r.crest.map((c) => c.toFixed(1)).join(' → ')})`);
check(r.crunch[0].change < r.crunch[1].change && r.crunch[1].change < r.crunch[2].change && Math.max(...r.crunch.map((c) => c.db)) - Math.min(...r.crunch.map((c) => c.db)) < 6,
  `Crunch is dirtier at each level (${r.crunch.map((c) => c.change.toFixed(2)).join(' → ')}), about as loud as each other (vs. clean ${r.crunch.map((c) => c.db.toFixed(1)).join(', ')} dB)`);
check(r.tape.clean === 'same' && r.tape.yawn === 'slow' && r.tape.zoomies === 'fast', `Sleepy: yawn plays at 75% (the note drops), zoomies at 125% (it rises)`);
check(Math.abs(r.backDb) < 1.5, `letting go of zoomies, the sound is back as it was (${r.backDb.toFixed(2)} dB)`);
check(errors.length === 0, 'no page errors ' + errors.join(' | '));
await browser.close(); server.close();
console.log(failed ? `${failed} failed` : 'all FX level checks passed'); process.exit(failed ? 1 : 0);
