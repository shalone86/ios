// Saving a take from Cozy Chords: the song as a WAV (with its ring-out, or
// as a clean loop), MIDI for Logic, stems for a DAW, and a Boba Beats song.

import { renderTake, performance, beatOf, playDrum, playBassNote } from './engine.js';
import { playChord, playString, makeMix } from './sound.js';
import { KEY_NAMES } from './theory.js';
import { finalize } from './codec/master.js';
import { toInt } from './codec/pcm.js';
import { encodeWav } from './codec/wav.js';
import { encodeZip } from './codec/zip.js';

const SR = 44100, TARGET = -14;   // LUFS: a gentle, finished level
const slug = (s) => s.toLowerCase().replace(/♭/g, 'b').replace(/♯/g, 's').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const baseName = (take) => `cozy-chords-${slug(KEY_NAMES[take.key ?? 0])}-${take.mode || 'major'}-${take.bpm}bpm`;
const channelsOf = (buf) => [Float32Array.from(buf.getChannelData(0)), Float32Array.from(buf.getChannelData(1))];
// the take itself, plus `tail` seconds of ring-out; with no tail, the ring-out
// is folded back onto the start, so it loops without a click or a gap
function shape(chs, seconds, tail) {
  const n = Math.round(seconds * SR);
  if (!tail) for (const c of chs) for (let i = n; i < c.length; i++) c[i - n] += c[i];
  return chs.map((c) => c.slice(0, Math.min(c.length, Math.round((seconds + tail) * SR))));
}

export async function songWav(take, { tail = 3 } = {}) {
  const { buffer, seconds } = await renderTake(take, { sr: SR, tail: Math.max(3, tail) });
  const out = shape(channelsOf(buffer), seconds, tail);
  finalize(out, SR, { target: TARGET, ceilingDb: -1 });
  return encodeWav(toInt(out, 24), SR, 24);
}

// Stems: the mix, then chords (with any arpeggio or strum), the melody
// swiped on the strings, bass and drums on their own, all the
// same length and level as in the mix, so they line up from bar 1 in a DAW.
export async function stemsZip(take, onStatus = () => {}) {
  onStatus('Mixing…');
  const mix = await renderTake(take, { sr: SR, tail: 3 });
  const mixChs = shape(channelsOf(mix.buffer), mix.seconds, 3);
  const { gainDb } = finalize(mixChs, SR, { target: TARGET, ceilingDb: -1 });
  const g = Math.pow(10, gainDb / 20), files = [{ name: 'mix.wav', bytes: encodeWav(toInt(mixChs, 24), SR, 24) }];
  const P = performance(take);
  const parts = [['chords', [...P.chords.filter((c) => !c.q), ...P.strings.filter((x) => x.a)]], ['melody', P.strings.filter((x) => !x.a)], ['bass', P.bass], ['drums', P.drums]].filter(([, l]) => l.length);
  for (const [k, [part]] of parts.entries()) {
    onStatus(`${part}…`);
    const { buffer } = await renderTake(take, { sr: SR, tail: 3, only: part === 'melody' ? 'strings' : part });
    const chs = shape(channelsOf(buffer), mix.seconds, 3);
    let pk = 0; for (const c of chs) for (let i = 0; i < c.length; i++) { c[i] *= g; pk = Math.max(pk, Math.abs(c[i])); }
    if (pk > 0.98) for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= 0.98 / pk;
    files.push({ name: `${k + 1}-${part}.wav`, bytes: encodeWav(toInt(chs, 24), SR, 24) });
  }
  return encodeZip(files.map((f) => ({ name: `${baseName(take)}/${f.name}`, bytes: f.bytes })));
}

// MIDI, 96 ticks a beat: chords (with any arpeggio or strum), the melody
// and bass each on a track and
// channel of their own, the drums on the drum channel (GM notes).
const GM = { kick: 36, snare: 38, rim: 37, hat: 42, shaker: 70 };
export function takeMidi(take) {
  const PPQ = 96, tick = (s) => Math.max(0, Math.round(s * take.bpm / 60 * PPQ)), P = performance(take);
  const end = tick(take.dur);
  const lanes = [
    { name: 'Cozy Chords', ch: 0, ev: [...P.chords.filter((c) => !c.q).flatMap((c) => c.notes.flatMap((m) => [[tick(c.t), 0x90, m, 90], [Math.max(tick(c.t) + 2, tick(c.end)), 0x80, m, 0]])),
      ...P.strings.filter((s) => s.a).flatMap((s) => [[tick(s.t), 0x90, s.m, Math.round(70 + 40 * Math.min(1, s.vel) - 10)], [tick(s.t) + (s.len ? Math.max(2, tick(s.len)) : PPQ / 2), 0x80, s.m, 0]])] },
    { name: 'Melody', ch: 1, ev: P.strings.filter((s) => !s.a).flatMap((s) => [[tick(s.t), 0x91, s.m, Math.round(70 + 40 * Math.min(1, s.vel) - 10)], [tick(s.t) + (s.len ? Math.max(2, tick(s.len)) : PPQ / 2), 0x81, s.m, 0]]) },
    { name: 'Bass', ch: 2, ev: P.bass.flatMap((b) => [[tick(b.t), 0x92, b.m, 95], [Math.max(tick(b.t) + 2, tick(b.t + b.len)), 0x82, b.m, 0]]) },
    { name: `Drums (${beatOf(take.beat).name})`, ch: 9, ev: P.drums.filter((d) => d.kind !== 'b').flatMap((d) => { const n = d.kind === 'g' ? beatOf(take.beat).groove.gm[d.d] : GM[d.kind]; return [[tick(d.t), 0x99, n, Math.round(100 * Math.min(1, d.vel))], [tick(d.t) + PPQ / 8, 0x89, n, 0]]; }) },
  ].filter((l) => l.ev.length);
  const chunk = (bytes) => [0x4d, 0x54, 0x72, 0x6b, (bytes.length >>> 24) & 255, (bytes.length >> 16) & 255, (bytes.length >> 8) & 255, bytes.length & 255, ...bytes];
  const track = (lane, first) => {
    const ev = lane.ev.sort((a, b) => a[0] - b[0] || ((a[1] & 0xf0) === 0x80 ? -1 : 1)), bytes = [];
    const vlq = (v) => { const o = [v & 0x7f]; while ((v >>= 7)) o.unshift((v & 0x7f) | 0x80); bytes.push(...o); };
    const name = new TextEncoder().encode(lane.name);
    vlq(0); bytes.push(0xff, 0x03, name.length, ...name);
    if (first) {
      const tempo = Math.round(60000000 / take.bpm), waltz = beatOf(take.beat).steps === 12;
      vlq(0); bytes.push(0xff, 0x51, 0x03, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255);
      vlq(0); bytes.push(0xff, 0x58, 0x04, waltz ? 3 : 4, 2, 24, 8);
    }
    let last = 0;
    for (const [t, st, a, b] of ev) { vlq(t - last); last = t; bytes.push(st, a, b); }
    vlq(Math.max(0, end - last)); bytes.push(0xff, 0x2f, 0x00);
    return chunk(bytes);
  };
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, lanes.length, (PPQ >> 8) & 255, PPQ & 255];
  return new Uint8Array([...head, ...lanes.flatMap((l, k) => track(l, k === 0))]);
}

// Hand a file over: a phone browser offers the share sheet, a computer downloads it.
export async function deliver(bytes, name, mime) {
  const file = new File([bytes], name, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: name }); return 'Shared'; } catch (e) { if (e.name === 'AbortError') return ''; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return 'Downloaded';
}

// ---------- handing the take to Boba Beats ----------
// The chords, the melody and the bass go across as notes on Boba's own
// bubbles (its scale grid, with a sharp or flat where a note is outside
// Boba's five-note scale), played by a Boba keyboard sampler of the Cozy
// sound. So any of them can be switched to another Boba instrument and keep
// the right notes. The drums go across as a kit: a bubble per drum sound.
const B_PPQ = 96, B_BAR = 384, B_COLS = 5, B_ROWS = 5;
const B_STEPS = { major: [0, 2, 4, 7, 9], minor: [0, 3, 5, 7, 10] };
const B_FLOOR = { bass: 28, pads: 41, melody: 45 };
const bid = () => Math.random().toString(36).slice(2, 10);
// the GM note of each of Boba's 25 drum bubbles, in order (its drums.js), and their families
const B_GM = [36, 35, 38, 40, 38, 42, 42, 44, 46, 39, 41, 45, 47, 48, 50, 51, 49, 70, 82, 54, 67, 37, 56, 76, 81];
const B_KIND = { 35: 'kick', 36: 'kick', 38: 'snare', 39: 'snare', 40: 'snare', 37: 'snare', 42: 'hat', 44: 'hat', 46: 'hat', 41: 'tom', 43: 'tom', 45: 'tom', 47: 'tom', 48: 'tom', 50: 'tom', 49: 'cym', 51: 'cym', 57: 'cym', 70: 'perc', 82: 'perc', 54: 'perc', 69: 'perc' };

// the octave shift that puts these notes inside the track's five rows
function octFor(ms, role, key) {
  const floor = B_FLOOR[role], root0 = floor + ((key - floor) % 12 + 12) % 12;
  const lo = Math.min(...ms), hi = Math.max(...ms);
  let oct = Math.floor((lo - root0) / 12);
  while (oct > -2 && hi > root0 + 12 * oct + 12 * (B_ROWS - 1) + 11) oct++;   // never really happens: five octaves is a lot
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

// one sound, alone, as a mono one-shot (with the room it has in the mix)
async function oneShot(play, secs) {
  const ctx = new OfflineAudioContext(2, Math.ceil(secs * SR), SR), mix = makeMix(ctx);
  play(ctx, mix);
  const b = await ctx.startRendering(), L = b.getChannelData(0), R = b.getChannelData(1), mono = new Float32Array(L.length);
  let end = 0;
  for (let i = 0; i < L.length; i++) { mono[i] = (L[i] + R[i]) / 2; if (Math.abs(mono[i]) > 0.0005) end = i; }
  const n = Math.min(mono.length, end + Math.round(SR * 0.02)), data = mono.slice(0, n);
  for (let i = Math.max(0, n - 200); i < n; i++) data[i] *= (n - i) / 200;
  return data;
}
// all the sounds raised together until the loudest peaks at Boba's 90%, so the balance holds
function pack(sounds) {
  let top = 0; for (const s of sounds) for (const v of s.data) top = Math.max(top, Math.abs(v));
  const g = top > 0 ? 0.9 / top : 1;
  return sounds.map((s) => {
    const pcm = new Int16Array(s.data.length);
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(s.data[i] * g * 32767)));
    const bytes = new Uint8Array(pcm.buffer); let str = '';
    for (let i = 0; i < bytes.length; i += 0x8000) str += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { name: s.name, root: s.root ?? 60, pitched: s.root != null, sr: SR, pcm: btoa(str) };
  });
}
// the middle note of a list: the one sampled, so the rest are bent as little as possible
const middle = (ms) => [...ms].sort((a, b) => a - b)[ms.length >> 1];

// grid: { key, steps } to place the notes on a Boba song's own grid (its key
// and five-note scale), when the take goes back into that song
export async function bobaSong(take, grid = null) {
  const P = performance(take), ticks = (s) => Math.round(s * take.bpm / 60 * B_PPQ);
  const key = grid ? grid.key : take.key ?? 0, mode = grid ? grid.steps : take.mode === 'minor' ? 'minor' : 'major';
  // lanes: { role, name, sound: { name, data, root } (a keyboard), or sounds (a kit), hits: [{ t, d, m | key, v }] }
  const lanes = [];
  const keys = async (role, name, hits, make) => {
    if (!hits.length) return;
    const m = middle(hits.map((h) => h.m));
    lanes.push({ role, name, hits, oct: octFor(hits.map((h) => h.m), role, key), sound: { name, root: m, data: await oneShot((ctx, mix) => make(ctx, mix, m), 2.6) } });
  };
  // the chords: one chord bubble each (its root, with Cozy's own chord shape),
  // held as long as it was. An auto-style's chords come too, but muted: the
  // notes the style made (arpeggios, strums) are the next track, and sound the same
  const styled = P.strings.filter((s) => s.a), byHand = P.strings.filter((s) => !s.a);
  // (in a take with both, only the held chords: the styled ones are in the notes)
  const allStyled = P.chords.every((c) => c.q), chords = allStyled ? P.chords : P.chords.filter((c) => !c.q);
  if (chords.length) {
    const v = chords[0].v;
    await keys('pads', 'Cozy Chords', chords.map((c) => ({ t: c.t, d: c.end - c.t, m: c.notes[0], ch: c.ch.shape, v: 0.8 })),
      (ctx, mix, m) => playChord(ctx, mix.voices, 0, v, [m]).release(1.6));
    const lane = lanes[lanes.length - 1];
    lane.chord = true; lane.muted = allStyled && styled.length > 0;
  }
  // the strings swiped by hand are the melody
  const string = (list) => (ctx, mix, m) => playString(ctx, mix.voices, 0, list[0].v, m);
  const asHits = (list) => list.map((x) => ({ t: x.t, d: x.len || 0.25, m: x.m, v: x.vel }));
  await keys('pads', 'Cozy Chord Notes', asHits(styled), string(styled));
  await keys('melody', 'Cozy Melody', asHits(byHand), string(byHand));
  const beat = beatOf(take.beat);
  await keys('bass', beat.groove ? `Cozy Bass (${beat.name})` : 'Cozy Bass', P.bass.map((x) => ({ t: x.t, d: x.len || 0.5, m: x.m, v: x.vel ?? 1 })),
    (ctx, mix, m) => playBassNote(ctx, mix.bass, { m, len: 0.5, vel: 1, g: !!beat.groove }, 0, beat));
  P.drums = P.drums.filter((d) => d.kind !== 'b');     // a loop from Boba is Boba's already
  if (P.drums.length) {
    // each drum sound once (a groove's drums by their own names), on the bubble
    // of the Boba drum it is (kick on Boom, snare on Crack, hat on Tick...), so
    // the track can switch between these sounds and Boba's own kit
    const keyOf = (d) => (d.kind === 'g' ? `g${d.d}` : d.kind), seen = new Map();
    for (const d of P.drums) if (!seen.has(keyOf(d))) seen.set(keyOf(d), d);
    const sounds = [], taken = new Set();
    for (const [k, d] of [...seen].slice(0, 25)) {
      const gm = d.kind === 'g' ? beat.groove.gm[d.d] : GM[d.kind];
      let slot = B_GM.findIndex((g, i) => g === gm && !taken.has(i));
      if (slot < 0) slot = B_GM.findIndex((g, i) => B_KIND[g] && B_KIND[g] === B_KIND[gm] && !taken.has(i));
      if (slot < 0) slot = [...B_GM.keys()].reverse().find((i) => !taken.has(i));
      taken.add(slot);
      sounds.push({ key: k, slot, name: d.kind === 'g' ? beat.groove.names[d.d] : k, data: await oneShot((ctx, mix) => playDrum(ctx, mix.drums, { ...d, vel: 1 }, 0, beat), 2) });
    }
    lanes.push({ role: 'drums', name: beat.groove ? beat.name : 'Cozy Beat', sounds, hits: P.drums.filter((d) => sounds.some((x) => x.key === keyOf(d))).map((d) => ({ t: d.t, d: 0.1, key: keyOf(d), v: Math.min(1, d.vel) })) });
  }
  // the tuned sounds levelled together, so their balance holds; the drums on
  // their own, up to the level of Boba's own kit
  const tuned = lanes.filter((l) => l.sound).map((l) => l.sound), hits = lanes.filter((l) => !l.sound).flatMap((l) => l.sounds);
  const packedTuned = pack(tuned), packedHits = pack(hits);
  const packed = lanes.flatMap((l) => (l.sound ? [packedTuned.shift()] : l.sounds.map(() => packedHits.shift())));
  const samples = {};
  let k = 0;
  const tracks = lanes.map((l) => {
    const t = { id: bid(), role: l.role, name: l.name, inst: 'sampler', vol: 0.9, pan: 0, oct: l.oct || 0, rev: 0, dly: 0, chord: l.chord ? 'triad' : 'off' };
    if (l.sound) {
      const id = 's' + bid(); samples[id] = packed[k++];
      t.smp = { mode: 'keys', key: id, kit: {}, shift: 'classic' };    // bent like a keyboard sampler, as Cozy's own strings are
    } else {
      const kit = {};
      l.sounds.forEach((s) => { const id = 's' + bid(); samples[id] = packed[k++]; kit[s.slot] = id; });
      t.smp = { mode: 'kit', key: null, kit };
      t.vol = 0.85;
    }
    return t;
  });
  const cellOf = (l, h) => {
    if (l.sound) return bobaCell(h.m, l.role, key, mode, l.oct);
    const slot = l.sounds.find((s) => s.key === h.key).slot;
    return { r: Math.floor(slot / B_COLS), c: slot % B_COLS, a: 0 };
  };
  // the take, cut into Boba's loops: 8 bars at a time, the last one as short as fits
  const total = ticks(take.dur), sections = [], blocks = [];
  for (let at = 0; at < total && sections.length < 8;) {
    const left = Math.ceil((total - at) / B_BAR), bars = [8, 4, 2, 1].find((b) => b <= left) || 1, len = bars * B_BAR;
    const ev = Object.fromEntries(tracks.map((t) => [t.id, []]));
    lanes.forEach((l, li) => {
      for (const h of l.hits) {
        const t = ticks(h.t) - at; if (t < 0 || t >= len) continue;
        const { r, c, a } = cellOf(l, h);
        ev[tracks[li].id].push({ t, d: Math.max(4, Math.min(len - t, ticks(h.d))), r, c, v: Math.min(1, 0.85 * (h.v || 1)), ...(a ? { a } : {}), ...(h.ch ? { ch: h.ch } : {}) });
      }
    });
    for (const list of Object.values(ev)) list.sort((a, b) => a.t - b.t);
    blocks.push({ sec: sections.length, rep: 1, off: {}, fx: [] });
    sections.push({ bars, ev, fx: [], mute: Object.fromEntries(tracks.filter((t, i) => lanes[i].muted).map((t) => [t.id, true])) });
    at += len;
  }
  const now = Date.now();
  return {
    v: 1, id: bid(), name: `Cozy Chords in ${KEY_NAMES[key]} ${mode}`, created: now, modified: now,
    bpm: take.bpm, swing: beat.swing ? 0.3 : 0, key, scale: mode, quant: B_PPQ / 4, metro: false, master: 'cozy',
    tracks, sections, cur: 0, song: sections.length > 1 ? blocks : [], latch: {}, space: { rev: 'hall', dly: 'ping' },
    samples,
  };
}

// The website: the apps share this site's storage, so the song waits in
// IndexedDB and Boba picks it up when it opens with ?from=chords.
export function handOff(file, key = 'chords') {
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

// ---------- back into the Boba song this loop came from ----------
// The take's chords and melody as Boba tracks (keyboard samplers of the
// Cozy sounds, notes on that song's own grid), with every note in ticks from
// the top of the take; Boba adds them to the song and section it sent.
//   from: what Boba sent ({ song, sec, track, key, steps })
export async function bobaTake(take, from) {
  const song = await bobaSong(take, { key: from.key, steps: from.steps });
  const tracks = song.tracks.filter((t) => t.role !== 'drums'), ev = Object.fromEntries(tracks.map((t) => [t.id, []]));
  let at = 0;
  for (const sec of song.sections) {
    for (const t of tracks) for (const e of sec.ev[t.id] || []) ev[t.id].push({ ...e, t: e.t + at });
    at += sec.bars * B_BAR;
  }
  const keep = new Set(tracks.map((t) => t.smp && t.smp.key));
  const samples = Object.fromEntries(Object.entries(song.samples).filter(([id]) => keep.has(id)));
  const mute = tracks.filter((t) => song.sections[0] && song.sections[0].mute[t.id]).map((t) => t.id);
  return { v: 1, from: 'chords', song: from.song, sec: from.sec, track: from.track, bars: take.bars, tracks, ev, samples, mute };
}
