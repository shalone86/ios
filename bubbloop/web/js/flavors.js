// Pop Pads' soda flavors as drum kits for Boba's drum tracks (sound only:
// Pop's effects stay in Pop). Each drum of a flavor goes on the bubble of the
// Boba drum it is (kick on Boom, snare on Crack...), so a pattern sounds
// right whichever kit plays it; bubbles a flavor has no drum for play Boba's.
// The sounds are made here from Pop's recipes (popkits.js, the same file as
// Pop Pads' kits.js), once per device, and kept with the other samples.

import { KITS, TONAL, renderKit } from './popkits.js';
import { getSample, ensureSamples, putSample } from './samples.js';

// the GM note of each of Boba's 25 drum bubbles (drums.js), and their families
const B_GM = [36, 35, 38, 40, 38, 42, 42, 44, 46, 39, 41, 45, 47, 48, 50, 51, 49, 70, 82, 54, 67, 37, 56, 76, 81];
const KIND = { 35: 'kick', 36: 'kick', 37: 'snare', 38: 'snare', 39: 'snare', 40: 'snare', 42: 'hat', 44: 'hat', 46: 'hat', 41: 'tom', 45: 'tom', 47: 'tom', 48: 'tom', 50: 'tom', 49: 'cym', 51: 'cym', 54: 'perc', 56: 'perc', 63: 'perc', 67: 'perc', 70: 'perc', 76: 'perc', 77: 'perc', 81: 'perc', 82: 'perc' };

export const FLAVORS = Object.entries(KITS).map(([id, k]) => ({ id, name: k.name, style: k.style }));

// which pad of the flavor goes on which bubble: { slot: padIndex }
export function flavorSlots(id) {
  const taken = new Set(), out = {};
  KITS[id].pads.forEach((pad, i) => {
    if (TONAL.includes(i)) return;
    let s = B_GM.findIndex((g, k) => g === pad.gm && !taken.has(k));
    if (s < 0) s = B_GM.findIndex((g, k) => KIND[g] && KIND[g] === KIND[pad.gm] && !taken.has(k));
    if (s < 0) s = [...B_GM.keys()].reverse().find((k) => !taken.has(k));
    if (s == null || s < 0) return;
    taken.add(s); out[s] = i;
  });
  return out;
}

// the flavor as a sampler kit: { slot: sampleId }, its sounds made if need be
export async function flavorKit(id) {
  const slots = flavorSlots(id), kit = {};
  for (const [s, i] of Object.entries(slots)) kit[s] = `pop-${id}-${i}`;
  try { await ensureSamples(Object.values(kit)); } catch (e) { /* no storage yet */ }
  if (Object.values(kit).every((x) => getSample(x))) return kit;
  const sr = 44100, bufs = await renderKit(id, sr);
  // the whole kit raised together until its loudest drum peaks at 90% (Boba's sample level), so its balance holds
  let top = 0;
  for (const i of Object.values(slots)) for (const v of bufs[i].getChannelData(0)) top = Math.max(top, Math.abs(v));
  const g = top > 0 ? 0.9 / top : 1;
  for (const [s, i] of Object.entries(slots)) {
    const d = Float32Array.from(bufs[i].getChannelData(0), (v) => v * g);
    await putSample(kit[s], `${KITS[id].name} ${KITS[id].pads[i].name}`, d, sr);
  }
  return kit;
}
