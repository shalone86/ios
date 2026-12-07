// Saving beats out of Pop Pads: the loop as a WAV, the pattern as MIDI (it
// lands on the right drums in Logic's Drum Kit Designer or any GM kit), and
// every sound on its own (stems) so a DAW can mix them.

import { renderSong, STEPS, padAt as padSettings } from './engine.js';
import { KITS } from './kits.js';
import { finalize } from './codec/master.js';
import { toInt } from './codec/pcm.js';
import { encodeWav } from './codec/wav.js';
import { encodeZip } from './codec/zip.js';

const TARGET = -12;   // LUFS: about as loud as a finished beat, with a clean ceiling
const SR = 44100;

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const baseName = (song) => `pop-pads-${slug(KITS[song.kit].name)}-${song.bpm}bpm`;
const channelsOf = (buf) => [Float32Array.from(buf.getChannelData(0)), Float32Array.from(buf.getChannelData(1))];
// trim the render to the loop itself, plus `tail` seconds of ring-out
const cut = (chs, seconds, tail) => chs.map((c) => c.slice(0, Math.min(c.length, Math.round((seconds + tail) * SR))));

export async function loopWav(song, { loops = 2, tail = 0 } = {}) {
  const { buffer, seconds } = await renderSong(song, { loops, sr: SR, tail: Math.max(2, tail) });
  // a loop that repeats cleanly: the ring-out from the end is folded back onto the start
  const chs = channelsOf(buffer), n = Math.round(seconds * SR);
  if (!tail) for (const c of chs) { for (let i = n; i < c.length; i++) c[i - n] += c[i]; }
  const out = cut(chs, seconds, tail);
  const stats = finalize(out, SR, { target: TARGET, ceilingDb: -1 });
  return { bytes: encodeWav(toInt(out, 24), SR, 24), stats };
}

// Stems: the mix, plus each sound on its own, all the same length and lined
// up from the first beat. As a loop (tail = 0) each one repeats cleanly, its
// ring-out folded onto the start; as a song (tail > 0) it ends by ringing out.
export async function stemsZip(song, { loops = 1, tail = 0 } = {}, onStatus = () => {}) {
  // the mix first, to learn how much gain the master adds; each stem gets the same
  onStatus('Mixing…');
  const mix = await renderSong(song, { loops, sr: SR, tail: Math.max(2, tail) });
  const n = Math.round(mix.seconds * SR);
  const wrap = (chs) => { if (!tail) for (const c of chs) for (let i = n; i < c.length; i++) c[i - n] += c[i]; return cut(chs, mix.seconds, tail); };
  const mixChs = wrap(channelsOf(mix.buffer));
  const { gainDb } = finalize(mixChs, SR, { target: TARGET, ceilingDb: -1 });
  const g = Math.pow(10, gainDb / 20);
  const files = [{ name: 'mix.wav', bytes: encodeWav(toInt(mixChs, 24), SR, 24) }];
  const bars = song.chain.length > 1 ? song.chain : [song.cur];
  const used = [...Array(16).keys()].filter((i) => bars.some((b) => song.patterns[b][i]));
  for (const i of used) {
    onStatus(`${KITS[song.kit].pads[i].name}…`);
    const { buffer } = await renderSong(song, { loops, solo: i, sr: SR, tail: Math.max(2, tail) });
    const chs = wrap(channelsOf(buffer));
    let pk = 0; for (const c of chs) for (let k = 0; k < c.length; k++) { c[k] *= g; pk = Math.max(pk, Math.abs(c[k])); }
    if (pk > 0.98) for (const c of chs) for (let k = 0; k < c.length; k++) c[k] *= 0.98 / pk;
    files.push({ name: `${String(i + 1).padStart(2, '0')}-${slug(KITS[song.kit].pads[i].name)}.wav`, bytes: encodeWav(toInt(chs, 24), SR, 24) });
  }
  return encodeZip(files.map((f) => ({ name: `${baseName(song)}/${f.name}`, bytes: f.bytes })));
}

// A standard MIDI file, 96 ticks a beat: the drums on the drum channel (GM
// notes, so they land on the right drums in Logic), and the bass, chords and
// lead each on a track of their own, with their real notes.
export function patternMidi(song, { loops = 1 } = {}) {
  const PPQ = 96, tps = PPQ / 4, bars = song.chain.length > 1 ? song.chain : [song.cur];
  const pads = KITS[song.kit].pads, swingTicks = Math.round(song.swing * tps * 0.66);
  const midiOf = (f) => Math.round(69 + 12 * Math.log2(f / 440));
  const lanes = { drums: { name: `Pop Pads ${KITS[song.kit].name}`, ch: 9, ev: [] } };
  const CH = { bass: 0, chord: 1, lead: 2 };
  for (let b = 0; b < bars.length * loops; b++) {
    const pi = bars[b % bars.length], pat = song.patterns[pi];
    for (let s = 0; s < STEPS; s++) {
      const at = (b * STEPS + s) * tps + (s % 2 ? swingTicks : 0);
      for (let i = 0; i < 16; i++) if ((pat[i] >> s) & 1) {
        // nudges and repeats come along, so the MIDI plays like the app
        const pad = pads[i], tw = padSettings(song, pi, i, s);
        let lane = lanes.drums, notes = [pad.gm], len = (k) => Math.max(2, Math.round((tps / k) * 0.9));
        if (pad.tone) {
          lane = lanes[pad.tone] = lanes[pad.tone] || { name: pad.name, ch: CH[pad.tone], ev: [] };
          const root = midiOf(pad.params.f) + Math.round(tw.pitch || 0) + (song.tune || 0);
          notes = (pad.params.notes || [0]).map((n) => root + n).filter((n) => n >= 0 && n < 128);
          len = () => Math.max(2, Math.round(tps * Math.max(0.25, tw.len || 1)) - 1);
        }
        const k = Math.max(1, Math.min(4, Math.round(tw.rep || 1))), t0 = Math.max(0, at + Math.round((tw.nudge || 0) * tps));
        for (let j = 0; j < k; j++) {
          const t = t0 + Math.round((j * tps) / k);
          for (const note of notes) lane.ev.push([t, 0x90 | lane.ch, note, j ? 80 : 100], [t + len(k), 0x80 | lane.ch, note, 0]);
        }
      }
    }
  }
  const end = bars.length * loops * STEPS * tps;
  const chunk = (bytes) => [0x4d, 0x54, 0x72, 0x6b, (bytes.length >>> 24) & 255, (bytes.length >> 16) & 255, (bytes.length >> 8) & 255, bytes.length & 255, ...bytes];
  const trackBytes = (lane, first) => {
    const ev = lane.ev.sort((a, b) => a[0] - b[0] || ((a[1] & 0xf0) === 0x80 ? -1 : 1));
    const bytes = [];
    const vlq = (v) => { const out = [v & 0x7f]; while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80); bytes.push(...out); };
    const name = new TextEncoder().encode(lane.name);
    vlq(0); bytes.push(0xff, 0x03, name.length, ...name);
    if (first) {
      const tempo = Math.round(60000000 / song.bpm);
      vlq(0); bytes.push(0xff, 0x51, 0x03, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255);
      vlq(0); bytes.push(0xff, 0x58, 0x04, 4, 2, 24, 8);
    }
    let last = 0;
    for (const [t, st, a, b] of ev) { vlq(t - last); last = t; bytes.push(st, a, b); }
    vlq(Math.max(0, end - last)); bytes.push(0xff, 0x2f, 0x00);
    return chunk(bytes);
  };
  const list = [lanes.drums, ...['bass', 'chord', 'lead'].filter((k) => lanes[k]).map((k) => lanes[k])];
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, list.length, (PPQ >> 8) & 255, PPQ & 255];
  return new Uint8Array([...head, ...list.flatMap((l, k) => trackBytes(l, k === 0))]);
}

// Hand a file to the person: the Android app saves it to Music or Download,
// a phone browser offers the share sheet, a computer downloads it.
export async function deliver(bytes, name, mime) {
  if (window.PopNative) {
    const id = window.PopNative.beginFile(name, mime);
    if (!id) throw new Error('Could not start the file');
    for (let o = 0; o < bytes.length; o += 0x30000) {
      let s = ''; const part = bytes.subarray(o, o + 0x30000);
      for (let i = 0; i < part.length; i += 0x8000) s += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000));
      if (!window.PopNative.appendFile(id, btoa(s))) throw new Error('Could not write the file');
    }
    const res = JSON.parse(window.PopNative.finishFile(id));
    if (!res.ok) throw new Error(res.error || 'Could not save the file');
    return `Saved to ${res.where}`;
  }
  const file = new File([bytes], name, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: name }); return 'Shared'; } catch (e) { if (e.name === 'AbortError') return ''; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return 'Downloaded';
}

// ---------- handing the beat to Boba Beats ----------
// Each sound goes across as it sounds here (pitch, length, filter, crush,
// volume and the mix's FX baked in); see bobaSong below for where it lands.
const B_PPQ = 96, B_STEP = 24, B_BAR = 384, B_COLS = 5;
const bid = () => Math.random().toString(36).slice(2, 10);

// One drum as a one-shot for Boba's sampler, with its settings and the mix
// (filter, drive, crush and the reverb's tail) baked in. `tw`: the settings
// for this version of the drum (its own, or a step's).
// `single`: a chord pad as one note (its root), for Boba to play note by note.
async function padSample(song, i, tw, sr, single = false) {
  const { Graph, voiceFor } = await import('./engine.js');
  const { renderKit, renderTone, renderVariant, TONAL } = await import('./kits.js');
  let buf;
  if (single) {
    const st = Math.round(tw.pitch || 0);
    buf = await renderVariant(song.kit, i, st, sr, { notes: [0] });
    tw = { ...tw, pitch: (tw.pitch || 0) - st };
  } else {
    const bufs = await renderKit(song.kit, sr);
    if (TONAL.includes(i)) await renderTone(song.kit, i, Math.round(tw.pitch || 0), sr);
    [buf, tw] = voiceFor(song.kit, bufs, i, tw, sr);
  }
  const rate = Math.pow(2, tw.pitch / 12), verb = (song.fx.verb || 0) > 0.02 ? 1.1 : 0;
  const len = buf.duration / rate * Math.max(0.04, tw.len) + 0.03 + verb;
  const ctx = new OfflineAudioContext(2, Math.ceil(len * sr), sr);
  const g = await Graph.create(ctx);
  // the LFO moves over time, so it cannot live in a one-shot: it is left out
  g.setFx({ ...song.fx, lfo: 0 }, song.bpm, 0);
  g.play(i, buf, 0, { ...tw, lfo: 0, nudge: 0, rep: 1 });
  const out = await ctx.startRendering(), L = out.getChannelData(0), R = out.getChannelData(1);
  // mono for Boba's sampler, trimmed where the sound has died away
  const mono = new Float32Array(L.length);
  let end = 0;
  for (let k = 0; k < L.length; k++) { mono[k] = (L[k] + R[k]) / 2; if (Math.abs(mono[k]) > 0.0005) end = k; }
  const n = Math.min(mono.length, end + Math.round(sr * 0.02)), data = mono.slice(0, n);
  for (let k = Math.max(0, n - 200); k < n; k++) data[k] *= (n - k) / 200;
  return { name: KITS[song.kit].pads[i].name, sr, data };
}
// Boba levels its own samples to 90% of full scale and plays every sampler
// sound relative to that; Pop's drums come out of its mix much lower. So a
// set of sounds is raised together (by `g`, or until its loudest peaks at
// 90%), which keeps the balance between them exactly as it was in Pop Pads.
const topOf = (sounds) => { let top = 0; for (const d of sounds) for (const v of d.data) top = Math.max(top, Math.abs(v)); return top; };
function packForBoba(drums, g = null) {
  if (g == null) { const top = topOf(drums); g = top > 0 ? 0.9 / top : 1; }
  return drums.map((d) => {
    const pcm = new Int16Array(d.data.length);
    for (let k = 0; k < pcm.length; k++) pcm[k] = Math.max(-32768, Math.min(32767, Math.round(d.data[k] * g * 32767)));
    const bytes = new Uint8Array(pcm.buffer);
    let s = ''; for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000));
    return { name: d.name, root: d.root ?? 60, pitched: d.root != null, sr: d.sr, pcm: btoa(s) };
  });
}

// Boba's grid: five rows of its five-note scale, from a floor per role
// (the same as Cozy Chords' hand-over and Boba's own theory.js)
const B_ROWS = 5;
const B_STEPS = { major: [0, 2, 4, 7, 9], minor: [0, 3, 5, 7, 10] };
const B_FLOOR = { bass: 28, pads: 41, melody: 45 };
// the GM note of each of Boba's 25 drum bubbles, in order (its drums.js), and their families
const B_GM = [36, 35, 38, 40, 38, 42, 42, 44, 46, 39, 41, 45, 47, 48, 50, 51, 49, 70, 82, 54, 67, 37, 56, 76, 81];
const B_KIND = { 35: 'kick', 36: 'kick', 38: 'snare', 39: 'snare', 40: 'snare', 37: 'snare', 42: 'hat', 44: 'hat', 46: 'hat', 41: 'tom', 43: 'tom', 45: 'tom', 47: 'tom', 48: 'tom', 50: 'tom', 49: 'cym', 51: 'cym', 57: 'cym', 70: 'perc', 82: 'perc', 54: 'perc', 56: 'perc', 63: 'perc', 76: 'perc', 77: 'perc', 81: 'perc', 67: 'perc' };
function octFor(ms, role, key) {
  const floor = B_FLOOR[role], root0 = floor + ((key - floor) % 12 + 12) % 12;
  const lo = Math.min(...ms), hi = Math.max(...ms);
  let oct = Math.floor((lo - root0) / 12);
  while (oct > -2 && hi > root0 + 12 * oct + 12 * (B_ROWS - 1) + 11) oct++;
  return Math.max(-2, Math.min(2, oct));
}
// a MIDI note as a bubble: row, column, and a sharp or flat (a) when it is off the scale
export function bobaCell(m, role, key, mode, oct) {
  const steps = Array.isArray(mode) ? mode : B_STEPS[mode] || B_STEPS.major, floor = B_FLOOR[role];
  const root = floor + ((key - floor) % 12 + 12) % 12 + 12 * oct;
  let best = null;
  for (let r = 0; r < B_ROWS; r++) for (let c = 0; c < B_COLS; c++) {
    const a = m - (root + 12 * r + steps[c]);
    if (!best || Math.abs(a) < Math.abs(best.a) || (Math.abs(a) === Math.abs(best.a) && a > 0)) best = { r, c, a };
  }
  return best;
}
const midiOf = (f) => Math.round(69 + 12 * Math.log2(f / 440));
const middle = (ms) => [...ms].sort((a, b) => a - b)[ms.length >> 1];

// The beat as a Boba song.
// - The drums are a real Boba drum track: each sound on the bubble of the
//   Boba drum it is (kick on Boom, snare on Crack...), so the track's Sounds
//   button can switch between these and Boba's own kit. Versions a step
//   changed (pitch, length, filter, crush) get bubbles of their own.
// - The bass, chord and lead are notes on Boba's scale grid, played by a
//   keyboard sampler of the Pop sound; a chord pad is split into its notes.
//   So any of them can be switched to another Boba instrument and keep the
//   right notes.
//   grid: { key, steps } to place the notes on a Boba song's own grid, when
//   the beat goes back into that song (else C minor, as every Pop kit is tuned)
export async function bobaSong(song, grid = null) {
  const { padAt, tweakOf } = await import('./engine.js');
  const { TONAL } = await import('./kits.js');
  const kit = KITS[song.kit], KEY = grid ? grid.key : 0, MODE = grid ? grid.steps : 'minor';
  const chain = song.chain.length > 1 ? song.chain.slice() : [song.cur];
  // one Boba section (loop) per pattern, in the order they first appear; the
  // chain becomes Boba's song, so any length comes across
  const order = [...new Set(chain)];
  const on = (pi, i, st) => (song.patterns[pi][i] >> st) & 1;
  const used = [...Array(16).keys()].filter((i) => order.some((pi) => song.patterns[pi][i]));
  const drumsUsed = used.filter((i) => !TONAL.includes(i)), tonalUsed = used.filter((i) => TONAL.includes(i));
  const look = (tw) => JSON.stringify(['pitch', 'len', 'filt', 'vol', 'crush'].map((k) => +(tw[k] || 0).toFixed(3)));
  const ticks = (s) => Math.round(s * song.bpm / 60 * B_PPQ);

  // the drums: their own settings first (on the matching Boba drum), then each version a step makes
  const taken = new Set(), versions = [], slotOf = new Map();
  const freeSlot = (gm) => {
    let s = B_GM.findIndex((g, k) => g === gm && !taken.has(k));
    if (s < 0 && B_KIND[gm]) s = B_GM.findIndex((g, k) => B_KIND[g] === B_KIND[gm] && !taken.has(k));
    if (s < 0) s = [...B_GM.keys()].reverse().find((k) => !taken.has(k)) ?? -1;
    if (s >= 0) taken.add(s);
    return s;
  };
  for (const i of drumsUsed) {
    const own = tweakOf(song, i), slot = freeSlot(kit.pads[i].gm);
    versions.push({ i, tw: own, slot }); slotOf.set(`${i}|${look(own)}`, slot);
  }
  for (const pi of order) for (let st = 0; st < STEPS; st++) for (const i of drumsUsed) {
    if (!on(pi, i, st)) continue;
    const tw = padAt(song, pi, i, st), key = `${i}|${look(tw)}`;
    if (slotOf.has(key) || taken.size >= 25) continue;
    const slot = freeSlot(kit.pads[i].gm);
    versions.push({ i, tw, slot, extra: true }); slotOf.set(key, slot);
  }
  const drumSounds = [];
  for (const v of versions) {
    const d = await padSample(song, v.i, v.tw, 44100);
    if (v.extra) d.name += ' ✦';
    v.len = d.data.length / d.sr;
    drumSounds.push(d);
  }

  // the tuned pads: every note they play, and one sample at the middle one
  const lanes = [];
  for (const i of tonalUsed) {
    const pad = kit.pads[i], role = ROLE[pad.tone], own = tweakOf(song, i);
    const base = midiOf(pad.params.f), notes = pad.params.notes || [0], arp = pad.params.arp || 0;
    const hits = [];
    order.forEach((pi, sec) => {
      for (let st = 0; st < STEPS; st++) if (on(pi, i, st)) {
        const tw = padAt(song, pi, i, st), root = base + Math.round(tw.pitch || 0) + (song.tune || 0);
        notes.forEach((n, j) => hits.push({ sec, st, tw, m: root + n, off: ticks(j * arp) }));
      }
    });
    const ms = hits.map((h) => h.m), m = middle(ms), at = { ...own, pitch: m - base };
    const d = await padSample(song, i, at, 44100, notes.length > 1);
    // a chord's notes, played together, come back to the chord's own level
    if (notes.length > 1) { const g = 1 / Math.sqrt(notes.length); for (let k = 0; k < d.data.length; k++) d.data[k] *= g; }
    d.name = `${pad.name}`; d.root = m;
    lanes.push({ i, role, own, hits, sound: d, len: d.data.length / d.sr, oct: octFor(ms, role, KEY) });
  }

  // the drums raised to the level of Boba's own kit; the tuned sounds by the
  // same amount (so Pop's balance holds), unless that would clip them
  const topD = topOf(drumSounds), topT = topOf(lanes.map((l) => l.sound));
  const gD = topD > 0 ? 0.9 / topD : 1, gT = topT > 0 ? (topD > 0 ? Math.min(gD, 0.98 / topT) : 0.9 / topT) : 1;
  const samples = {}, drumKit = {};
  packForBoba(drumSounds, gD).forEach((x, k) => { const id = 's' + bid(); samples[id] = x; drumKit[versions[k].slot] = id; });
  packForBoba(lanes.map((l) => l.sound), gT).forEach((x, k) => { const id = 's' + bid(); samples[id] = x; lanes[k].key = id; });

  const track = (role, name, inst, extra = {}) => ({ id: bid(), role, name, inst, vol: 0.8, pan: 0, oct: 0, rev: 0.1, dly: 0, chord: 'off', ...extra });
  const drumTrack = drumsUsed.length || !tonalUsed.length
    ? track('drums', `Pop ${kit.name} drums`, 'sampler', { vol: 0.85, rev: 0, smp: { mode: 'kit', key: null, kit: drumKit } }) : null;
  for (const l of lanes) l.track = track(l.role, `Pop ${kit.pads[l.i].name}`, 'sampler', { vol: 0.9, rev: 0, oct: l.oct, smp: { mode: 'keys', key: l.key, kit: {}, shift: 'classic' } });
  // Boba's own players, for whatever Pop Pads did not bring
  const brought = new Set(lanes.map((l) => l.role));
  const others = [track('bass', 'Bass', 'bassGuitar', { rev: 0 }), track('pads', 'Pads', 'epiano', { vol: 0.7, rev: 0.3, chord: 'triad', pan: -0.1 }), track('melody', 'Melody', 'piano', { vol: 0.75, rev: 0.25, dly: 0.15, pan: 0.1 })]
    .filter((t) => !brought.has(t.role));
  const tracks = [...(drumTrack ? [drumTrack] : []), ...lanes.map((l) => l.track), ...others];

  // a hit, with its step repeats (ratchets) and nudge, as Boba notes
  const place = (list, st, tw, cell, len, v, off = 0) => {
    const k = Math.max(1, Math.min(4, Math.round(tw.rep || 1)));
    for (let j = 0; j < k; j++) {
      const t = Math.max(0, Math.min(B_BAR - 1, st * B_STEP + off + Math.round((tw.nudge || 0) * B_STEP + (j * B_STEP) / k)));
      const d = Math.max(4, Math.min(B_BAR, k > 1 ? Math.round(B_STEP / k) : len));
      list.push({ t, d, r: cell.r, c: cell.c, v: Math.min(1, j ? v * 0.82 : v), ...(cell.a ? { a: cell.a } : {}) });
    }
  };
  const sections = order.map((pi, sec) => {
    const ev = Object.fromEntries(tracks.map((t) => [t.id, []]));
    if (drumTrack) for (let st = 0; st < STEPS; st++) for (const i of drumsUsed) {
      if (!on(pi, i, st)) continue;
      const tw = padAt(song, pi, i, st), slot = slotOf.get(`${i}|${look(tw)}`) ?? slotOf.get(`${i}|${look(tweakOf(song, i))}`);
      const v = versions.find((x) => x.slot === slot);
      place(ev[drumTrack.id], st, tw, { r: Math.floor(slot / B_COLS), c: slot % B_COLS }, ticks(v ? v.len : 0.3), 0.85);
    }
    for (const l of lanes) for (const h of l.hits) if (h.sec === sec) {
      const len = ticks(l.len * (h.tw.len || 1) / (l.own.len || 1));
      place(ev[l.track.id], h.st, h.tw, bobaCell(h.m, l.role, KEY, MODE, l.oct), len, Math.min(1, 0.85 * (h.tw.vol || 1) / (l.own.vol || 1)), h.off);
    }
    for (const list of Object.values(ev)) list.sort((a, b) => a.t - b.t);
    return { bars: 1, ev, fx: [], mute: {} };
  });
  // the chain, as Boba's song: repeats of the same pattern in a row become one block
  const songBlocks = [];
  for (const pi of chain) {
    const sec = order.indexOf(pi), last = songBlocks[songBlocks.length - 1];
    if (last && last.sec === sec) last.rep++; else songBlocks.push({ sec, rep: 1, off: {}, fx: [] });
  }
  const now = Date.now();
  return {
    v: 1, id: bid(), name: `Pop Pads ${kit.name} beat`, created: now, modified: now,
    bpm: song.bpm, swing: Math.min(1, song.swing * 1.32), key: KEY, scale: MODE, quant: B_STEP, metro: false, mv: 2, master: 'sweet',
    tracks, sections, cur: 0, song: chain.length > 1 ? songBlocks : [], latch: {}, space: { rev: 'hall', dly: 'ping' },
    samples,
  };
}
const ROLE = { bass: 'bass', chord: 'pads', lead: 'melody' };

// ---------- back into the Boba song a loop came from ----------
// The drums (and any bass, chord or lead pads) as Boba tracks, with every
// note in ticks from the top: one bar per pattern of the chain, in order.
//   from: what Boba sent ({ song, sec, track, key, steps })
export async function popBack(song, from) {
  const b = await bobaSong(song, { key: from.key, steps: from.steps });
  const tracks = b.tracks.filter((t) => t.inst === 'sampler'), ev = Object.fromEntries(tracks.map((t) => [t.id, []]));
  const chain = song.chain.length > 1 ? song.chain : [song.cur], order = [...new Set(chain)];
  chain.forEach((pi, bar) => {
    const sec = b.sections[order.indexOf(pi)];
    for (const t of tracks) for (const e of sec.ev[t.id] || []) ev[t.id].push({ ...e, t: e.t + bar * B_BAR });
  });
  return { v: 1, from: 'pop', song: from.song, sec: from.sec, track: from.track, bars: chain.length, tracks, ev, samples: b.samples };
}

// The website: Pop Pads and Boba Beats share this site's storage, so the song
// waits in IndexedDB and Boba picks it up when it opens with ?from=pop.
export function handOff(file, key = 'pop') {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('bubble-handoff', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('songs');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('songs', 'readwrite');
      tx.objectStore('songs').put({ file, at: Date.now() }, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    };
  });
}

// ---------- handing the groove to Cozy Chords ----------
// The drums of the pattern (or chain), each sounding exactly as it does here
// (every version a step gives it, as its own one-shot), with where each hit
// falls; and this kit's bass pad, made at every note Cozy may ask of it, so
// the bass keeps the pattern's rhythm (and its steps' pitches, as intervals)
// while following Cozy's chords. The chord and lead pads stay behind: Cozy
// brings its own harmony.
const BASS_PAD = 1;
export async function cozyGroove(song) {
  const { padAt, tweakOf } = await import('./engine.js');
  const { TONAL } = await import('./kits.js');
  const bars = song.chain.length > 1 ? song.chain.slice() : [song.cur];
  const on = (pi, i, st) => (song.patterns[pi][i] >> st) & 1;
  const look = (tw) => JSON.stringify(['pitch', 'len', 'filt', 'vol', 'crush'].map((k) => +(tw[k] || 0).toFixed(3)));
  const drumPads = [...Array(16).keys()].filter((i) => !TONAL.includes(i));
  const versions = [], idOf = new Map(), hits = [], bassHits = [];
  const own = tweakOf(song, BASS_PAD);
  bars.forEach((pi, b) => {
    for (let st = 0; st < STEPS; st++) {
      for (const i of drumPads) if (on(pi, i, st)) {
        const tw = padAt(song, pi, i, st), key = `${i}|${look(tw)}`;
        if (!idOf.has(key)) { idOf.set(key, versions.length); versions.push({ i, tw }); }
        hits.push({ b, s: st, d: idOf.get(key), nudge: +(tw.nudge || 0).toFixed(3), rep: Math.max(1, Math.min(4, Math.round(tw.rep || 1))) });
      }
      if (on(pi, BASS_PAD, st)) {
        const tw = padAt(song, pi, BASS_PAD, st);
        bassHits.push({ b, s: st, st: Math.round((tw.pitch || 0) - (own.pitch || 0)), len: +(tw.len || 1).toFixed(3), vel: +Math.min(2, (tw.vol || 0.85) / (own.vol || 0.85)).toFixed(3), nudge: +(tw.nudge || 0).toFixed(3), rep: Math.max(1, Math.min(4, Math.round(tw.rep || 1))) });
      }
    }
  });
  const sounds = [];
  for (const v of versions) { const d = await padSample(song, v.i, { ...v.tw, nudge: 0, rep: 1 }, 44100); d.gm = KITS[song.kit].pads[v.i].gm; sounds.push(d); }
  // the bass at each note Cozy may ask: every chord root from E2 to D#3, plus each interval the pattern uses
  const steps = [...new Set([0, ...bassHits.map((h) => h.st)])], notes = new Set();
  for (const st of steps) for (let r = 40; r <= 51; r++) notes.add(r + st);
  const bassNotes = [...notes].filter((m) => m >= 24 && m <= 72).sort((a, b) => a - b), bassSounds = [];
  for (const m of bassNotes) bassSounds.push(await padSample(song, BASS_PAD, { ...own, pitch: m - 36, nudge: 0, rep: 1 }, 44100));
  // everything levelled together, so drums and bass keep their balance
  const packed = packForBoba([...sounds, ...bassSounds]);
  return {
    v: 1, from: 'pop', name: `${KITS[song.kit].name} groove`, kit: song.kit, bars: bars.length, steps: STEPS,
    swing: song.swing || 0, bpm: song.bpm,
    drums: packed.slice(0, sounds.length).map((x, k) => ({ ...x, gm: sounds[k].gm })),
    hits,
    bass: { pad: KITS[song.kit].pads[BASS_PAD].name, notes: Object.fromEntries(bassNotes.map((m, k) => [m, packed[sounds.length + k]])), hits: bassHits },
  };
}
