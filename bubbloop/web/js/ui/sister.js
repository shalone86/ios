// Boba as the home station: a track can go out to a sister app on this site
// and come back with what was made there.
//
//   toSister('chords', p, track): the current loop, rendered as audio, goes
//     to Cozy Chords with the song's key, scale and tempo. Cozy plays it as
//     its beat; its "↩ Boba" button sends the take back ('chords-back').
//   toSister('pop', p, track): the same for Pop Pads, from a drum track, with
//     that drum track left out of the audio; Pop's ↩ Boba sends the beat back
//     ('pop-back') and the old drum track is muted in that loop.
//   takeBack(file) adds what came back to the same song and loop as new tracks.
//
// Everything passes through IndexedDB ('bubble-handoff', store 'songs'),
// which the apps share because they are on the same website.

import { renderProject } from '../render.js';
import { scaleById, BAR } from '../theory.js';
import * as S from '../state.js';
import { unpackSamples } from '../samples.js';

const label = (i) => String.fromCharCode(65 + i);

function put(key, file) {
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
const toPcm = (f) => { const d = new Int16Array(f.length); for (let i = 0; i < f.length; i++) d[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767))); return d; };

// the address of a sister app next to this one (/boba/ → /chords/)
export const sisterUrl = (app, query) => new URL(`../${app}/${query}`, location.href).href;

export async function toSister(app, p, track) {
  const sec = p.sections[p.cur], scale = scaleById(p.scale);
  // one pass of the loop, its echoes wrapped round to the top, so it repeats
  // without a seam (for Pop Pads, without the drums being replaced)
  let what = p;
  if (app === 'pop') { what = JSON.parse(S.serialize(p)); const s = what.sections[what.cur]; s.mute = { ...(s.mute || {}), [track.id]: true }; }
  const r = await renderProject(what, { what: 'loop', seamless: true });
  await put(`boba-to-${app}`, {
    v: 1, from: 'boba', song: p.id, songName: p.name, sec: p.cur, label: label(p.cur), track: track.id,
    key: p.key, steps: scale.steps, minor: scale.parent[2] === 3, bpm: p.bpm, bars: sec.bars,
    sr: r.sampleRate, L: toPcm(r.channels[0]), R: toPcm(r.channels[1]),
  });
  location.href = sisterUrl(app, '?from=boba');
}

// What came back (a Cozy take, a Pop beat), into the song and loop it was
// made for. The loop grows (repeating what is there) if it is longer, up to
// 8 bars; if shorter, it repeats to fill the loop. Each part becomes a new
// track; with no room for tracks, it goes on the one it was started from.
// A Pop beat replaces the drums it was made without: they are muted there.
// Returns { project, added, label, muted } or null.
export async function takeBack(f) {
  const p = S.loadProject(f.song);
  if (!p) return null;
  await unpackSamples(f.samples);
  const secIdx = p.sections[f.sec] ? f.sec : 0, sec = p.sections[secIdx];
  const want = [1, 2, 4, 8].find((b) => b >= Math.min(8, f.bars)) || 8;
  if (sec.bars < want) S.setBars(p, secIdx, want);
  const len = sec.bars * BAR, span = Math.max(1, f.bars) * BAR, added = [];
  for (const t of f.tracks) {
    let into = null;
    if (p.tracks.length < S.MAX_TRACKS) {
      const same = p.tracks.filter((x) => x.name === t.name).length;
      into = { ...t, name: same ? `${t.name} ${same + 1}` : t.name };
      p.tracks.push(into);
      for (const s of p.sections) s.ev[into.id] = [];
      added.push(into);
    } else into = p.tracks.find((x) => x.id === f.track) || p.tracks[p.tracks.length - 1];
    if ((f.mute || []).includes(t.id) && added.includes(into)) sec.mute = { ...(sec.mute || {}), [into.id]: true };
    const list = sec.ev[into.id] || (sec.ev[into.id] = []);
    for (let off = 0; off < len; off += span) for (const e of f.ev[t.id] || []) if (e.t + off < len) S.insertSorted(list, { ...e, t: e.t + off, d: Math.min(e.d, len - e.t - off) });
  }
  let muted = null;
  const was = p.tracks.find((x) => x.id === f.track);
  if (f.from === 'pop' && was && added.length) { sec.mute = { ...(sec.mute || {}), [was.id]: true }; muted = was; }
  p.cur = secIdx;
  p.modified = Date.now();
  const fixed = S.repair(p);
  S.saveProject(fixed);
  return { project: fixed, added, label: label(secIdx), muted, from: f.from };
}
