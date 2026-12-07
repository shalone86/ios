// Boba as the home station: a track can go out to a sister app on this site
// and come back with what was made there.
//
//   toCozy(track): the current section, rendered as audio, goes to Cozy
//     Chords with the song's key, scale and tempo. Cozy plays it as its beat;
//     its "↩ Boba" button sends the take back (key 'chords-back'), and
//     takeFromCozy adds it to the same song and section as new tracks.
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

export async function toCozy(p, track) {
  const sec = p.sections[p.cur], scale = scaleById(p.scale);
  // one pass of the loop, its echoes wrapped round to the top, so it repeats without a seam
  const r = await renderProject(p, { what: 'loop', seamless: true });
  await put('boba-loop', {
    v: 1, from: 'boba', song: p.id, songName: p.name, sec: p.cur, label: label(p.cur), track: track.id,
    key: p.key, steps: scale.steps, minor: scale.parent[2] === 3, bpm: p.bpm, bars: sec.bars,
    sr: r.sampleRate, L: toPcm(r.channels[0]), R: toPcm(r.channels[1]),
  });
  location.href = sisterUrl('chords', '?from=boba');
}

// The take from Cozy, into the song and section it came from. The section
// grows (repeating what is there) if the take is longer, up to 8 bars. Each
// Cozy part becomes a new track; with no room for tracks, it goes on the one
// it was started from. Returns { project, added } or null.
export async function takeFromCozy(f) {
  const p = S.loadProject(f.song);
  if (!p) return null;
  await unpackSamples(f.samples);
  const secIdx = p.sections[f.sec] ? f.sec : 0, sec = p.sections[secIdx];
  const want = [1, 2, 4, 8].find((b) => b >= Math.min(8, f.bars)) || 8;
  if (sec.bars < want) S.setBars(p, secIdx, want);
  const len = sec.bars * BAR, added = [];
  for (const t of f.tracks) {
    let into = null;
    if (p.tracks.length < S.MAX_TRACKS) {
      const same = p.tracks.filter((x) => x.name === t.name).length;
      into = { ...t, name: same ? `${t.name} ${same + 1}` : t.name };
      p.tracks.push(into);
      for (const s of p.sections) s.ev[into.id] = [];
      added.push(into);
    } else into = p.tracks.find((x) => x.id === f.track) || p.tracks[p.tracks.length - 1];
    const list = sec.ev[into.id] || (sec.ev[into.id] = []);
    for (const e of f.ev[t.id] || []) if (e.t < len) S.insertSorted(list, { ...e, d: Math.min(e.d, len - e.t) });
  }
  p.cur = secIdx;
  p.modified = Date.now();
  const fixed = S.repair(p);
  S.saveProject(fixed);
  return { project: fixed, added, label: label(secIdx) };
}
