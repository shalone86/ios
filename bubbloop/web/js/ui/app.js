// Boba Beats UI: wires the bubbles, pads and buttons to the engine.

import { ROWS, COLS, STEP, BAR, KEY_NAMES, scaleById, chordLabel, cellNotes, CHORDS } from '../theory.js';
import { Engine } from '../engine.js';
import { padFor } from '../drums.js';
import { getSample, prepareNatural, recordMic, addSample, unpackSamples } from '../samples.js';
import { FX } from '../graph.js';
import { instrumentById } from '../instruments.js';
import * as S from '../state.js';
import { MidiController } from '../midi.js';
import { haptic, keepAwake, onBack, onPause, exitApp, goOffline, isNative } from '../platform.js';
import { mountIcons, icon, FACE, mascot, ROLE_COLOR, ROLE_COLOR_LO, FX_ART } from './art.js';
import { Particles } from './particles.js';
import { openSheets, closeSheet, sheetIsOpen, startBacking, soundsName } from './sheets.js';
import { tips, unlockAudio } from '../tips.js';
import { takeBack } from './sister.js';

const tip = tips('boba');

const $ = (id) => document.getElementById(id);
const el = {
  app: $('app'), splash: $('splash'), projectName: $('project-name'), tempo: $('tempo-label'), key: $('key-label'),
  sections: $('sections'), bars: $('btn-bars'), undo: $('btn-undo'), metro: $('btn-metro'), play: $('btn-play'), rec: $('btn-rec'),
  map: $('loopmap'), count: $('count'), hint: $('hint'), tracks: $('tracks'), tools: $('tools'), steps: $('steps'),
  stage: $('stage'), grid: $('grid'), fx: $('fxview'), mix: $('mixview'), song: $('songview'), tabs: $('tabs'), toast: $('toast'),
};

export const app = {
  engine: new Engine(),
  project: null,
  settings: S.loadSettings(),
  view: 'play',
  trackId: null,
  focus: { r: 0, c: 0 },
  stepsOn: false,
  stepBar: 0,
  stepLen: STEP,            // how long a note placed in the step editor rings
  eraser: false,
  songSel: -1,
  fxTrack: false,           // FX pads act on the current track rather than the whole mix
  nowBlock: -1,
  watch: false,             // song mode, watching the bubbles instead of the song table
  follow: (() => { try { return localStorage.getItem('bubbloop.follow') === '1'; } catch (e) { return false; } })(),
};
// the bubbles are on screen: the Play tab, or watching the song
const gridShown = () => app.view === 'play' || (app.view === 'song' && app.watch);
const engine = app.engine;
const particles = new Particles($('particles'));

const midiHeldCells = new Map();
let midiPulseTimer = null;
function renderMidiButton() {
  const btn = $('btn-midi');
  if (!btn) return;
  btn.hidden = !midi.supported;
  if (!midi.supported) return;
  const count = midi.inputs().length + midi.outputs().length;
  btn.classList.toggle('has-midi', count > 0 || !!midi.settings().outId);
  const active = midi.lastActivity && Date.now() - midi.lastActivity.at < 300;
  btn.classList.toggle('on', !!active);
  if (active) {
    clearTimeout(midiPulseTimer);
    midiPulseTimer = setTimeout(() => btn.classList.remove('on'), 240);
  }
}

const midi = new MidiController({
  getProject: () => app.project,
  getCurTrack: () => curTrack(),
  getSettings: () => app.settings.midi,
  onNoteOn({ track, r, c, acc, vel }) {
    if (!engine.ready) {
      engine.wake(app.project).catch(() => {});
      if (!engine.ready) { toast('Click anywhere once to unlock audio', 1600); return 0; }
    }
    const id = engine.noteOn(track, r, c, vel, { acc });
    if (id && gridShown() && track.id === curTrack().id) {
      const cell = cellEl(r, c);
      if (cell) {
        cell.classList.add('on');
        sparkle(cell, 3);
        midiHeldCells.set(id, cell);
      }
    }
    const pod = el.tracks.querySelector(`[data-track="${track.id}"]`);
    if (pod && !pod.classList.contains('hit')) {
      pod.classList.add('hit');
      setTimeout(() => pod.classList.remove('hit'), 110);
    }
    if (app.stepsOn && track.id === curTrack().id && (app.focus.r !== r || app.focus.c !== c)) {
      app.focus = { r, c };
      renderSteps();
      updateBadges();
    }
    return id;
  },
  onNoteOff(id) {
    engine.noteOff(id);
    const cell = midiHeldCells.get(id);
    if (cell) {
      midiHeldCells.delete(id);
      const heldByMouse = [...pointers.values()].some((p) => p.cell === cell);
      const heldByMidi = [...midiHeldCells.values()].includes(cell);
      if (!heldByMouse && !heldByMidi) cell.classList.remove('on');
    }
  },
  onBend(id, cents) {
    engine.bend(id, cents);
  },
  onChange() {
    renderMidiButton();
    if (sheetIsOpen()) document.dispatchEvent(new CustomEvent('bubbloop:midi'));
  },
});
app.midi = midi;
engine.midiOut = midi;

export const curTrack = () => app.project.tracks.find((t) => t.id === app.trackId) || app.project.tracks[0];
const curSection = () => app.project.sections[app.project.cur];
const variantOf = (track) => app.project.tracks.filter((t) => t.role === track.role).indexOf(track);
export const trackMascot = (track, cls = '') => mascot(track.role, variantOf(track), cls);
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

// ---------- saving ----------

let saveTimer = null;
export function touch() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    S.saveProject(app.project);
    prepareNatural(app.project, { evict: true });     // new notes for the sampler, if any
  }, 700);
}
function saveNow() {
  clearTimeout(saveTimer);
  if (app.project) S.saveProject(app.project);
}

let toastTimer = null;
export function toast(msg, ms = 1900) {
  el.toast.textContent = msg;
  el.toast.hidden = false;
  el.toast.style.animation = 'none';
  void el.toast.offsetWidth;
  el.toast.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, ms);
}

// ---------- top bar + transport ----------

function renderTop() {
  const p = app.project;
  el.projectName.textContent = p.name;
  el.tempo.textContent = Math.round(p.bpm);
  el.key.textContent = `${KEY_NAMES[p.key]} ${scaleById(p.scale).name.toLowerCase()}`;
}

// Re-rendering a strip must not throw away where it was scrolled to.
function keepScroll(node, fn) {
  const x = node.scrollLeft, y = node.scrollTop;
  fn();
  node.scrollLeft = x; node.scrollTop = y;
}

function renderSections() { keepScroll(el.sections, drawSections); }
function drawSections() {
  const p = app.project;
  let html = '';
  if (engine.mode === 'song') {
    html = p.song.map((b, i) => `<button class="sec block ${i === app.nowBlock ? 'cur' : ''} ${i === app.songSel ? 'sel' : ''}" data-block="${i}">${S.SECTION_NAMES[b.sec]}${b.rep > 1 ? `<small>×${b.rep}</small>` : ''}</button>`).join('');
    if (!p.song.length) html = '<span class="label" style="font-size:12.500px;opacity:.85;padding:0 4px">Song is empty: add blocks below</span>';
  } else {
    html = p.sections.map((s, i) => `<button class="sec ${i === p.cur ? 'cur' : ''} ${engine.queued === i ? 'queued' : ''} ${S.sectionIsEmpty(s) ? '' : 'has'}" data-sec="${i}">${S.SECTION_NAMES[i]}</button>`).join('');
    if (p.sections.length < S.MAX_SECTIONS) html += '<button class="sec add" data-sec="add" aria-label="Add section">+</button>';
  }
  el.sections.innerHTML = html;
  el.bars.textContent = `${curSection().bars} bar${curSection().bars > 1 ? 's' : ''}`;
  el.bars.hidden = engine.mode === 'song';
}

export function renderTransport() {
  el.play.classList.toggle('on', engine.playing);
  el.play.querySelector('.ico').dataset.ico = engine.playing ? 'stop' : 'play';
  mountIcons(el.play);
  el.rec.classList.toggle('on', engine.recording);
  el.undo.toggleAttribute('disabled', !S.canUndo());
  el.metro.classList.toggle('on', !!app.project.metro); el.metro.setAttribute('aria-pressed', String(!!app.project.metro));
  keepAwake(engine.playing);
  if (!engine.playing) { el.count.innerHTML = ''; app.nowBlock = -1; }
  updateHint();
}

function updateHint() {
  const empty = S.sectionIsEmpty(curSection());
  let text = '';
  if (!engine.playing && empty && engine.mode === 'loop') text = 'Tap bubbles to play · the pink button loops it';
  else if (engine.recording && empty && engine.mode === 'loop') text = 'Recording… play something!';
  el.hint.textContent = text;
  // a first loop is down: show where the other instruments are (once)
  if (!empty && !engine.recording && engine.mode === 'loop') tip.show('tracks', 'add drums or bass on top: tap a track here', el.tracks);
}

// ---------- track pods ----------

function renderTracks() { keepScroll(el.tracks, drawTracks); }
function drawTracks() {
  const p = app.project;
  const cur = curTrack();
  let html = p.tracks.map((t) => `
    <button class="pod ${t.id === cur.id ? 'cur' : ''} ${S.isMuted(p, t) ? 'muted' : ''}" data-track="${t.id}">
      ${trackMascot(t)}
      <span class="name">${esc(t.name)}</span>
      <span class="mute" data-mute="${t.id}" role="button" aria-label="Mute ${esc(t.name)}">${S.isMuted(p, t) ? 'zzz' : 'on'}</span>
    </button>`).join('');
  if (p.tracks.length < S.MAX_TRACKS) html += '<button class="pod add" data-track="add" aria-label="Add track">+</button>';
  el.tracks.innerHTML = html;
}

// ---------- tool row ----------

function renderTools() { keepScroll(el.tools, drawTools); }
function drawTools() {
  const p = app.project, t = curTrack();
  const chip = (id, label, on = false, extra = '') => `<button class="pill small ${on ? 'on' : ''} ${extra}" data-tool="${id}">${label}</button>`;
  let html = '';
  if (app.view === 'play') {
    if (t.role === 'drums') {
      html += chip('grooves', 'Grooves ▾');
      // which kit plays the pattern: Boba's, the sounds it was brought in with, or a Pop Pads flavor
      html += chip('drumsound', `Sounds: ${esc(soundsName(t))} ▾`, t.inst === 'sampler');
    }
    else {
      html += chip('inst', esc(instrumentById(t.inst).name) + ' ▾');
      if (t.inst === 'sampler') html += chip('sampler', 'Sample ▾', true);
      const ch = CHORDS.find((c) => c.id === t.chord) || CHORDS[0];
      const mixed = t.chords && Object.keys(t.chords).length > 0;
      html += chip('chord', (mixed ? 'Chords: mixed' : t.chord === 'off' ? 'Chords: off' : 'Chords: ' + ch.name) + ' ▾', mixed || t.chord !== 'off');
      html += chip('acc', engine.acc > 0 ? '♯ sharp' : engine.acc < 0 ? '♭ flat' : '♮', engine.acc !== 0);
      html += `<span class="stepper"><button data-tool="oct-">−</button><span>oct ${t.oct > 0 ? '+' : ''}${t.oct}</span><button data-tool="oct+">+</button></span>`;
    }
    html += chip('steps', icon('steps') + 'Steps', app.stepsOn);
    html += chip('eraser', icon('eraser') + 'Erase', app.eraser, 'warn');
    html += chip('clear', 'Clear');
    html += chip('redo', icon('redo'), false, S.canRedo() ? '' : 'dim');
  } else if (app.view === 'fx') {
    const n = curSection().fx.length + p.song.reduce((a, b) => a + b.fx.length, 0);
    html += chip('fxtarget', app.fxTrack ? `On: ${esc(t.name)} only` : 'On: whole mix', app.fxTrack);
    html += '<span class="label">Hold a pad. Record to keep it.</span>';
    // clear just the part you are on, or everything
    const blk = engine.mode === 'song' ? p.song[app.nowBlock >= 0 ? app.nowBlock : app.songSel] : null;
    if (blk && blk.fx.length) html += chip('clearfx-block', `Clear this block (${blk.fx.length})`);
    if (engine.mode !== 'song' && curSection().fx.length) html += chip('clearfx-sec', `Clear ${S.SECTION_NAMES[p.cur]} (${curSection().fx.length})`);
    if (n) html += chip('clearfx', `Clear all ${n}`);
  } else if (app.view === 'mix') {
    html += '<span class="label">Balance your band</span>';
  } else if (app.view === 'song' && app.watch) {
    html += chip('watch-off', icon('left') + 'Song');
    html += chip('follow', 'Follow the action', app.follow);
    html += `<span class="label">${engine.playing ? 'Watching' : 'Press play to watch'}${app.follow ? '' : ' · tap a track to watch it'}</span>`;
  } else if (app.view === 'song') {
    const b = p.song[app.songSel];
    if (p.song.length) html += chip('watch', icon('bubbles') + 'Watch');
    if (b) {
      html += chip('blk-sec', `Plays ${S.SECTION_NAMES[b.sec]} ▾`);
      html += chip('blk-rep', `×${b.rep}`);
      html += chip('blk-left', icon('left')) + chip('blk-right', icon('right'));
      html += chip('blk-copy', icon('copy') + 'Copy') + chip('blk-del', icon('trash'));
    } else if (p.song.length) {
      html += '<span class="label">Tap a bubble to rest a track. Hold one for fills and energy.</span>';
    } else {
      html += '<span class="label">Arrange your loops into a whole song</span>';
    }
  }
  el.tools.innerHTML = html;
}

// ---------- bubble grid ----------

function renderGrid() {
  const p = app.project, t = curTrack();
  const drums = t.role === 'drums';
  const cells = [];
  for (let r = ROWS - 1; r >= 0; r--) {
    for (let c = 0; c < COLS; c++) {
      const idx = r * COLS + c;
      let cls, label = '';
      if (drums) {
        const pad = padFor(t, r, c).pad, own = t.inst === 'sampler' && t.smp && t.smp.mode === 'kit' && getSample((t.smp.kit || {})[idx]);
        cls = 'kind-' + pad.kind;
        label = own ? own.name.slice(0, 7) : pad.name;
      } else {
        cls = 'hue-' + c + (c === 0 ? ' root' : '');
        const kitSmp = t.inst === 'sampler' && t.smp && t.smp.mode === 'kit';
        if (kitSmp) { const sm = getSample((t.smp.kit || {})[idx]); label = sm ? sm.name.slice(0, 7) : 'hold'; }
        else if (S.chordOf(t, c) !== 'off') label = chordLabel(p, c, S.chordOf(t, c));
        else if (app.settings.names) label = KEY_NAMES[cellNotes(p, t, r, c)[0] % 12];
      }
      const size = drums && !t.group ? 92 : 95 - r * 4;
      const bob = 3.200 + ((idx * 37) % 17) / 10, delay = -((idx * 53) % 29) / 10;
      cells.push(`<div class="cell ${cls}" data-r="${r}" data-c="${c}"><div class="bub" style="--k:${size / 100};--bob:${bob}s;--delay:${delay}s"><div class="orb ${label ? 'labeled' : ''}"><div class="face">${FACE}</div>${label ? `<span class="lbl">${esc(label)}</span>` : ''}<i class="badge"></i></div></div></div>`);
    }
  }
  el.grid.innerHTML = cells.join('');
  el.grid.classList.toggle('erasing', app.eraser);
  updateBadges();
}

const cellEl = (r, c) => el.grid.children[(ROWS - 1 - r) * COLS + c];

// The grid fills the stage cleanly: square on portrait/narrow stages, and
// stretched comfortably across wide landscape/desktop stages while keeping
// every bubble circular.
function fitGrid() {
  const b = el.stage.getBoundingClientRect();
  const cell = Math.max(30, Math.floor(Math.min(b.width / COLS, b.height / ROWS)));
  const h = Math.max(150, Math.floor(Math.min(b.height, cell * ROWS)));
  const wide = b.width > b.height * 1.08 && window.innerWidth >= 560;
  const w = wide ? Math.max(h, Math.floor(Math.min(b.width, h * 1.45))) : h;
  el.grid.style.width = `${w}px`;
  el.grid.style.height = `${h}px`;
  el.grid.style.setProperty('--cell', `${Math.min(w / COLS, h / ROWS)}px`);
}

function updateBadges() {
  const list = S.trackEvents(app.project, app.project.cur, curTrack().id);
  const has = new Set(list.map((e) => e.r * COLS + e.c));
  for (const cell of el.grid.children) {
    const idx = +cell.dataset.r * COLS + +cell.dataset.c;
    cell.classList.toggle('has', has.has(idx));
    cell.classList.toggle('focus', app.stepsOn && +cell.dataset.r === app.focus.r && +cell.dataset.c === app.focus.c);
  }
}

function cellColor(cell) {
  return getComputedStyle(cell.firstElementChild).getPropertyValue('--hue').trim() || '#fff';
}

function sparkle(cell, n = 4) {
  const b = cell.getBoundingClientRect();
  particles.burst(b.left + b.width / 2, b.top + b.height / 2, cellColor(cell), n, b.width * 0.4);
}

const pointers = new Map();

function pressCell(cell, e) {
  const r = +cell.dataset.r, c = +cell.dataset.c, t = curTrack();
  if (app.eraser) {
    if (S.clearCell(app.project, app.project.cur, t.id, r, c)) {
      sparkle(cell, 7);
      haptic();
      afterEdit();
    }
    return null;
  }
  const b = cell.getBoundingClientRect();
  const dx = (e.clientX - (b.left + b.width / 2)) / (b.width / 2), dy = (e.clientY - (b.top + b.height / 2)) / (b.height / 2);
  const vel = Math.max(0.5, Math.min(1, 1.050 - 0.5 * Math.pow(Math.hypot(dx, dy), 1.5)));
  const id = engine.noteOn(t, r, c, vel);
  cell.classList.add('on');
  sparkle(cell, 3);
  if (app.settings.haptics) haptic();
  if (app.stepsOn && (app.focus.r !== r || app.focus.c !== c)) {
    app.focus = { r, c };
    renderSteps();
    updateBadges();
  } else {
    app.focus = { r, c };
  }
  return id;
}

function releasePointer(pid) {
  const cur = pointers.get(pid);
  if (!cur) return;
  pointers.delete(pid);
  clearTimeout(cur.hold);
  if (cur.id) engine.noteOff(cur.id);
  if (![...pointers.values()].some((p) => p.cell === cur.cell)) cur.cell.classList.remove('on');
}

// Let go of every finger we think is down. Used when a fresh first touch
// arrives (so no other finger can really be down), and when the app loses
// focus: a mash of many fingers can leave lifts the browser never reports.
function releaseAllPointers() {
  for (const pid of [...pointers.keys()]) releasePointer(pid);
  if (bubbleRec) finishBubbleRecording(bubbleRec);
  for (const cell of el.grid.querySelectorAll('.cell.on')) cell.classList.remove('on');
  fxReleaseAll();
}
let fxReleaseAll = () => {};

// The audio engine is woken without waiting for it: the touch must be
// registered straight away, or a finger lifted while the engine wakes is
// never seen and its note hangs.
function wakeNow() {
  if (!engine.ready) engine.wake(app.project).catch(() => {});
}

// ---------- kit mode: hold a bubble to record into it ----------

const kitTrack = () => { const t = curTrack(); return t.role !== 'drums' && t.inst === 'sampler' && t.smp && t.smp.mode === 'kit' ? t : null; };
let bubbleRec = null;      // { pid, cell, slot, rec: Promise, stop: bool }

function startBubbleRecording(cell, pid) {
  const t = kitTrack(), slot = +cell.dataset.r * COLS + +cell.dataset.c;
  cell.classList.add('rec');
  if (app.settings.haptics) haptic();
  const job = { pid, cell, slot, t, at: performance.now(), stop: false };
  bubbleRec = job;
  job.rec = engine.wake(app.project).then(() => recordMic(engine.ctx)).then((r) => {
    job.recorder = r;
    // the click or the beat, if chosen in the sampler (a beat already playing keeps going)
    job.backing = startBacking(app.settings.recWith);
    toast('Recording… let go to keep it', 1200);
    if (job.stop) finishBubbleRecording(job);
  }).catch((err) => {
    cell.classList.remove('rec');
    bubbleRec = null;
    toast(err && err.name === 'NotAllowedError' ? 'Microphone permission is off: allow it in the app or browser settings' : 'The microphone could not start', 3500);
  });
}

async function finishBubbleRecording(job) {
  if (!job.recorder) { job.stop = true; return; }       // let go before the microphone opened
  if (bubbleRec === job) bubbleRec = null;
  if (job.backing) job.backing();
  job.cell.classList.remove('rec');
  const sound = await job.recorder.stop();
  if (sound.data.length < sound.sr * 0.08) { toast('Hold the bubble while you make the sound'); return; }
  const made = await addSample(sound.data, sound.sr, `Pad ${job.slot + 1}`);
  if (!made) { toast('That was silent: try again, a little louder'); return; }
  S.pushUndo(app.project);
  job.t.smp.kit[job.slot] = made.id;
  touch(); renderGrid();
  engine.g.playSample(job.t, Math.floor(job.slot / COLS), job.slot % COLS, 'off', 0.9, engine.now + 0.05);
}

function bindGrid() {
  el.grid.addEventListener('pointerdown', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell) return;
    e.preventDefault();
    if (e.isPrimary && pointers.size) releaseAllPointers();
    if (pointers.has(e.pointerId)) releasePointer(e.pointerId);
    wakeNow();
    const kit = !app.eraser && kitTrack();
    if (kit) {
      const slot = +cell.dataset.r * COLS + +cell.dataset.c;
      if (!getSample((kit.smp.kit || {})[slot])) {
        if (!bubbleRec) startBubbleRecording(cell, e.pointerId);
        return;
      }
    }
    const rec = { cell, id: pressCell(cell, e), y0: e.clientY };
    // in kit mode, holding a filled bubble opens its sampler menu
    if (kit) rec.hold = setTimeout(() => {
      releasePointer(e.pointerId);
      app.focus = { r: +cell.dataset.r, c: +cell.dataset.c };
      openSheets.sampler(kit);
    }, 750);
    pointers.set(e.pointerId, rec);
  });
  el.grid.addEventListener('pointermove', (e) => {
    const cur = pointers.get(e.pointerId);
    if (!cur) return;
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const cell = hit && hit.closest && hit.closest('#grid .cell');
    if (!cell) return;
    if (cell === cur.cell) {
      // wiggling up and down on a bubble bends its pitch, up to a whole tone
      const dy = cur.y0 - e.clientY, h = cell.getBoundingClientRect().height;
      if (cur.id && (cur.bent || Math.abs(dy) > 6)) {
        cur.bent = true;
        engine.bend(cur.id, Math.max(-200, Math.min(200, (dy / h) * 260)));
      }
      return;
    }
    // sliding across bubbles plays each one in turn
    if (kitTrack() && !getSample((kitTrack().smp.kit || {})[+cell.dataset.r * COLS + +cell.dataset.c])) return;
    releasePointer(e.pointerId);
    pointers.set(e.pointerId, { cell, id: pressCell(cell, e), y0: e.clientY });
  });
  const up = (e) => {
    if (bubbleRec && bubbleRec.pid === e.pointerId) finishBubbleRecording(bubbleRec);
    releasePointer(e.pointerId);
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  el.grid.addEventListener('contextmenu', (e) => e.preventDefault());
}

// ---------- step strip ----------

function renderSteps() {
  el.steps.hidden = !(app.stepsOn && app.view === 'play');
  if (el.steps.hidden) return;
  const p = app.project, t = curTrack(), sec = curSection();
  app.stepBar = Math.min(app.stepBar, sec.bars - 1);
  const { r, c } = app.focus;
  const drums = t.role === 'drums';
  const name = drums ? padFor(t, r, c).pad.name : (S.chordOf(t, c) !== 'off' ? chordLabel(p, c, S.chordOf(t, c)) : KEY_NAMES[cellNotes(p, t, r, c)[0] % 12]);
  const list = S.trackEvents(p, p.cur, t.id);
  const base = app.stepBar * 16;
  let html = `<div class="head"><span>Steps for <b>${esc(name)}</b>. Tap a bubble to pick another.</span><span class="sp"></span>`;
  if (!drums) html += `<button class="pill small" data-step="len">rings ${{ 24: '1/16', 48: '1/8', 96: '1/4', 192: '1/2', 384: '1 bar' }[app.stepLen]}</button>`;
  if (sec.bars > 1) html += `<span class="stepper"><button data-step="prev">‹</button><span>bar ${app.stepBar + 1}/${sec.bars}</span><button data-step="next">›</button></span>`;
  html += '</div><div class="row">';
  const cell = cellEl(r, c);
  const hue = cell ? cellColor(cell) : '#ff9cc2';
  for (let s = 0; s < 16; s++) {
    const t0 = (base + s) * STEP;
    const on = list.some((e) => e.r === r && e.c === c && e.t >= t0 && e.t < t0 + STEP);
    html += `<button class="step ${s % 4 === 0 ? 'beat' : ''} ${on ? 'on' : ''}" style="--hue:${hue}" data-step="${base + s}"></button>`;
  }
  el.steps.innerHTML = html + '</div>';
}

// ---------- FX pads ----------

// the lock a pad shows is the one for where the pads act now: the whole mix, or this track
const latchKey = (k) => (app.fxTrack ? `${k}@${curTrack().id}` : k);
function renderFx() {
  const latch = app.project.latch || {};
  el.fx.innerHTML = FX.map((f, i) => `
    <div class="fx fx-${i} ${f.zones ? 'zoned' : ''} ${latch[latchKey(f.id)] ? 'latched on' : ''}" data-fx="${f.id}">
      ${FX_ART[f.id]}
      <b>${f.name}</b><small>${f.sub}</small>
      ${f.zones ? `<div class="zones">${f.zones.map((z) => `<i>${z}</i>`).join('')}</div>` : ''}
      <button class="lock" data-lock="${f.id}" aria-label="Keep ${f.name} on">${icon('lock')}</button>
    </div>`).join('');
}

function bindFx() {
  const held = new Map();
  const zoneOf = (pad, f, x) => {
    if (!f.zones) return null;
    const b = pad.getBoundingClientRect();
    return Math.max(0, Math.min(f.zones.length - 1, Math.floor(((x - b.left) / b.width) * f.zones.length)));
  };
  const showZone = (pad, z) => pad.querySelectorAll('.zones i').forEach((n, i) => n.classList.toggle('z', i === z));
  el.fx.addEventListener('pointerdown', (e) => {
    const pad = e.target.closest('.fx');
    if (!pad) return;
    e.preventDefault();
    if (e.isPrimary && held.size) fxReleaseAll();
    if (held.has(e.pointerId)) up(e);
    wakeNow();
    const f = FX.find((x) => x.id === pad.dataset.fx);
    if (e.target.closest('.lock')) {
      const tr = app.fxTrack ? curTrack().id : null, on = !app.project.latch[latchKey(f.id)];
      engine.setLatch(f.id, on, f.zones ? Math.floor(f.zones.length / 2) : null, tr);
      pad.classList.toggle('latched', on);
      pad.classList.toggle('on', on);
      showZone(pad, on && f.zones ? Math.floor(f.zones.length / 2) : -1);
      toast(on ? `${f.name} stays on${tr ? ` for ${curTrack().name} only` : ''}` : `${f.name} released${tr ? ` on ${curTrack().name}` : ''}`);
      touch();
      return;
    }
    const z = zoneOf(pad, f, e.clientX);
    const tr = app.fxTrack ? curTrack().id : null;
    engine.fxDown(f.id, z, tr);
    pad.classList.add('on');
    showZone(pad, z);
    if (app.settings.haptics) haptic();
    const b = pad.getBoundingClientRect();
    particles.burst(e.clientX, e.clientY, getComputedStyle(pad).getPropertyValue('--hue').trim(), 6, b.width * 0.3);
    held.set(e.pointerId, { pad, f, z, tr });
  });
  el.fx.addEventListener('pointermove', (e) => {
    const h = held.get(e.pointerId);
    if (!h || !h.f.zones) return;
    const z = zoneOf(h.pad, h.f, e.clientX);
    if (z === h.z) return;
    h.z = z;
    engine.fxDown(h.f.id, z, h.tr);       // re-trigger with the new setting
    showZone(h.pad, z);
  });
  const up = (e) => {
    const h = held.get(e.pointerId);
    if (!h) return;
    held.delete(e.pointerId);
    engine.fxUp(h.f.id, h.tr);
    if (!app.project.latch[latchKey(h.f.id)]) { h.pad.classList.remove('on'); showZone(h.pad, -1); }
    if (engine.recording) renderTools();
  };
  fxReleaseAll = () => { for (const pid of [...held.keys()]) up({ pointerId: pid }); };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  el.fx.addEventListener('contextmenu', (e) => e.preventDefault());
}

// ---------- mixer ----------

function renderMix() { keepScroll(el.mix, drawMix); }
function drawMix() {
  const p = app.project, cur = curTrack();
  const slider = (id, key, val) => `<input type="range" min="0" max="100" value="${Math.round(val * 100)}" data-mix="${id}:${key}" style="--fill:${Math.round(val * 100)}%">`;
  el.mix.innerHTML = p.tracks.map((t) => `
    <div class="strip ${t.id === cur.id ? 'cur' : ''} ${S.isMuted(p, t) ? 'muted' : ''} ${engine.solo.size && !engine.solo.has(t.id) ? 'hushed' : ''}" data-strip="${t.id}">
      <div class="row1">
        ${trackMascot(t)}
        <button class="who" data-mixinst="${t.id}"><b>${esc(t.name)}</b><small>${t.role === 'drums' ? 'Grooves' : esc(instrumentById(t.inst).name)} ▾</small></button>
        <button class="pill small solo ${engine.solo.has(t.id) ? 'on' : ''}" data-mixsolo="${t.id}" aria-pressed="${engine.solo.has(t.id)}" aria-label="Solo ${esc(t.name)}">solo</button>
        <button class="pill small ${S.isMuted(p, t) ? '' : 'on'}" data-mixmute="${t.id}">${S.isMuted(p, t) ? 'zzz' : 'on'}</button>
        <button class="pill round small" data-mixmore="${t.id}" aria-label="More">⋯</button>
      </div>
      <div class="sliders">
        <div><label>Volume</label>${slider(t.id, 'vol', t.vol)}</div>
        <div><label>Cloud</label>${slider(t.id, 'rev', t.rev)}</div>
        <div><label>Echo</label>${slider(t.id, 'dly', t.dly)}</div>
      </div>
    </div>`).join('') + `
    <div class="mixfoot">
      ${p.tracks.length < S.MAX_TRACKS ? '<button class="pill small" data-mixadd="1">+ Add a track</button>' : ''}
      <button class="pill small" data-mixmaster="1">Mastering: ${esc(p.master)} ▾</button>
      <button class="pill small" data-mixspace="1">Cloud & Echo type ▾</button>
    </div>`;
}

function bindMix() {
  el.mix.addEventListener('input', (e) => {
    const m = e.target.dataset.mix;
    if (!m) return;
    const [id, key] = m.split(':');
    const t = app.project.tracks.find((x) => x.id === id);
    t[key] = +e.target.value / 100;
    e.target.style.setProperty('--fill', e.target.value + '%');
    engine.syncTrack(t);
    touch();
  });
  el.mix.addEventListener('click', (e) => {
    const d = e.target.closest('button')?.dataset || {};
    if (d.mixinst) { selectTrack(d.mixinst); openSheets.instrument(curTrack()); }
    else if (d.mixmute) toggleMute(d.mixmute);
    else if (d.mixsolo) toggleSolo(d.mixsolo);
    else if (d.mixmore) openSheets.track(app.project.tracks.find((t) => t.id === d.mixmore));
    else if (d.mixadd) openSheets.addTrack();
    else if (d.mixmaster) openSheets.master();
    else if (d.mixspace) openSheets.space();
  });
}

// ---------- song matrix ----------

function renderSong() {
  const old = el.song.querySelector('.matrix');
  const x = old ? old.scrollLeft : 0, y = old ? old.scrollTop : 0;
  drawSong();
  const now = el.song.querySelector('.matrix');
  if (now) { now.scrollLeft = x; now.scrollTop = y; }
}
function drawSong() {
  const p = app.project;
  if (!p.song.length) {
    el.song.innerHTML = `<div class="matrix"><div class="song-empty">
      <p>Song mode strings your loops together. Each column is a block of the song; each bubble wakes or rests one track.</p>
      <button class="pill on" data-song="build">Start with my sections</button>
      <button class="pill" data-song="add">+ Add one block</button>
    </div></div>`;
    return;
  }
  const head = p.song.map((b, i) => `<th class="${i === app.songSel ? 'col-sel' : ''} ${i === app.nowBlock ? 'col-now' : ''}" data-col="${i}"><button class="colhead" data-block="${i}">${S.SECTION_NAMES[b.sec]}<small>${b.rep > 1 ? '×' + b.rep + ' · ' : ''}${p.sections[b.sec].bars * b.rep} bar${p.sections[b.sec].bars * b.rep > 1 ? 's' : ''}</small></button></th>`).join('');
  const rows = p.tracks.map((t) => {
    const hue = ROLE_COLOR[t.role], lo = ROLE_COLOR_LO[t.role];
    const cells = p.song.map((b, i) => {
      const empty = !(p.sections[b.sec].ev[t.id] || []).length;
      return `<td class="${i === app.songSel ? 'col-sel' : ''} ${i === app.nowBlock ? 'col-now' : ''}" data-col="${i}"><button class="sb ${b.off[t.id] ? 'off' : ''} ${empty ? 'empty' : ''} ${b.sp && b.sp[t.id] ? (b.sp[t.id].fill ? 'fill' : 'spiced') : ''}" style="--hue:${hue};--hue-lo:${lo}" data-cell="${i}:${t.id}" aria-label="${esc(t.name)} in block ${i + 1}"><i></i></button></td>`;
    }).join('');
    return `<tr><th class="rowhead">${trackMascot(t)}</th>${cells}<td></td></tr>`;
  }).join('');
  const secs = Math.round(S.songSeconds(p));
  el.song.innerHTML = `
    <div class="matrix"><table>
      <thead><tr><th class="rowhead">blocks</th>${head}<th><button class="addcol" data-song="add" aria-label="Add block">+</button></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="songfoot"><span>${S.songBars(p)} bars · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}</span><span class="sp"></span>
      <button class="pill small ${engine.loopSong ? 'on' : ''}" data-song="loop">${icon('loop')}Repeat</button>
      <button class="pill small" data-song="export">${icon('share')}Export</button></div>`;
}

function markSongColumn() {
  el.song.querySelectorAll('[data-col]').forEach((n) => n.classList.toggle('col-now', +n.dataset.col === app.nowBlock));
  followBlock();
}

// While a song plays, keep the block that is sounding in view: both in the
// strip at the top and in the matrix. Only sideways, and only if it is off
// screen or near an edge, so it never fights a finger.
function followBlock() {
  if (app.nowBlock < 0) return;
  const bring = (scroller, node, lead = 0) => {
    if (!scroller || !node) return;
    const s = scroller.getBoundingClientRect(), n = node.getBoundingClientRect();
    if (n.left < s.left + lead || n.right > s.right - 8) {
      scroller.scrollTo({ left: scroller.scrollLeft + (n.left - s.left) - lead - (s.width - lead - n.width) / 2, behavior: 'smooth' });
    }
  };
  bring(el.sections, el.sections.querySelector(`[data-block="${app.nowBlock}"]`));
  bring(el.song.querySelector('.matrix'), el.song.querySelector(`thead [data-col="${app.nowBlock}"]`), 46);
}

function bindSong() {
  longPress(el.song, '.sb', (node) => {
    const [i, id] = node.dataset.cell.split(':');
    if (app.settings.haptics) haptic();
    openSheets.spice(+i, id);
  });
  el.song.addEventListener('click', (e) => {
    const d = e.target.closest('button')?.dataset || {};
    const p = app.project;
    if (d.song === 'build') {
      S.pushUndo(p);
      p.sections.forEach((s, i) => { if (!S.sectionIsEmpty(s) || i === 0) p.song.push({ sec: i, rep: 2, off: { ...(s.mute || {}) }, fx: [] }); });
      app.songSel = 0;
    } else if (d.song === 'add') {
      S.addBlock(p);
      app.songSel = p.song.length - 1;
    } else if (d.song === 'loop') {
      engine.loopSong = !engine.loopSong;
    } else if (d.song === 'export') {
      openSheets.exporter();
      return;
    } else if (d.block != null) {
      app.songSel = app.songSel === +d.block ? -1 : +d.block;
      engine.songFrom = Math.max(0, app.songSel);
    } else if (d.cell) {
      const [i, id] = d.cell.split(':');
      S.pushUndo(p);
      const b = p.song[+i];
      if (b.off[id]) delete b.off[id]; else b.off[id] = true;
      const btn = e.target.closest('button');
      btn.classList.toggle('off', !!b.off[id]);
      if (!b.off[id]) { const r = btn.getBoundingClientRect(); particles.burst(r.left + r.width / 2, r.top + r.height / 2, btn.style.getPropertyValue('--hue'), 4, 16); }
      if (app.settings.haptics) haptic();
      touch();
      renderTransport();
      return;
    } else return;
    touch();
    renderSong(); renderTools(); renderSections(); renderTransport();
  });
}

// ---------- loop map ----------

const mapLayer = document.createElement('canvas');

// rounded bar, with a fallback for canvases that predate roundRect()
function pill(g, x, y, w, h) {
  const r = Math.min(h / 2, w / 2);
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r);
  else {
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  g.fill();
}
let mapDirty = true;

function sizeMap() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const b = el.map.getBoundingClientRect();
  const w = Math.max(10, Math.round(b.width * dpr)), h = Math.max(10, Math.round(b.height * dpr));
  if (el.map.width !== w || el.map.height !== h) {
    el.map.width = mapLayer.width = w;
    el.map.height = mapLayer.height = h;
    mapDirty = true;
  }
  return dpr;
}

function drawMapLayer(secIdx) {
  const dpr = sizeMap();
  const p = app.project, sec = p.sections[secIdx] || curSection();
  const len = S.sectionLen(sec);
  const g = mapLayer.getContext('2d');
  const W = mapLayer.width, H = mapLayer.height;
  g.clearRect(0, 0, W, H);
  for (let t = 0; t <= len; t += BAR / 4) {
    const x = Math.round((t / len) * W) + 0.5;
    g.strokeStyle = t % BAR === 0 ? 'rgba(255,255,255,.3)' : 'rgba(255,255,255,.1)';
    g.lineWidth = dpr;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
  }
  const lanes = p.tracks.length + 1;
  const pad = 4 * dpr, laneH = (H - pad * 2) / lanes;
  const cur = curTrack();
  p.tracks.forEach((t, i) => {
    const top = pad + i * laneH;
    if (t.id === cur.id) { g.fillStyle = 'rgba(255,255,255,.1)'; g.fillRect(0, top, W, laneH); }
    g.fillStyle = ROLE_COLOR[t.role];
    g.globalAlpha = (sec.mute && sec.mute[t.id]) ? 0.3 : 1;
    for (const e of sec.ev[t.id] || []) {
      const x = (e.t / len) * W;
      if (t.role === 'drums') {
        const r = Math.max(1.200 * dpr, laneH * 0.3 * (0.6 + 0.4 * e.v));
        g.beginPath(); g.arc(x + r, top + laneH / 2, r, 0, Math.PI * 2); g.fill();
      } else {
        const hgt = Math.max(2 * dpr, laneH * 0.4);
        const y = top + (laneH - hgt) * (1 - (e.r * COLS + e.c) / 24);
        const w = Math.max(3 * dpr, (e.d / len) * W - dpr);
        pill(g, x, y, w, hgt);
      }
    }
    g.globalAlpha = 1;
  });
  const fxTop = pad + p.tracks.length * laneH;
  const blk = app.nowBlock >= 0 ? p.song[app.nowBlock] : null;
  g.fillStyle = 'rgba(255,255,255,.85)';
  for (const e of sec.fx) {
    pill(g, (e.t / len) * W, fxTop + laneH * 0.2, Math.max(3 * dpr, (e.d / len) * W), laneH * 0.6);
  }
  if (blk && blk.fx.length) {
    g.fillStyle = '#ffd966';
    for (const e of blk.fx) {
      const local = e.t % len;
      pill(g, (local / len) * W, fxTop + laneH * 0.2, Math.max(3 * dpr, (e.d / len) * W), laneH * 0.6);
    }
  }
  mapDirty = false;
}

let shownSec = 0;
function drawMap(pos) {
  const secIdx = pos && pos.seg ? pos.seg.secIdx : app.project.cur;
  if (mapDirty || secIdx !== shownSec) { shownSec = secIdx; drawMapLayer(secIdx); }
  const g = el.map.getContext('2d');
  const W = el.map.width, H = el.map.height;
  g.clearRect(0, 0, W, H);
  g.drawImage(mapLayer, 0, 0);
  if (pos && pos.seg) {
    const x = (pos.local / pos.len) * W;
    const grad = g.createLinearGradient(x - 26, 0, x, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(255,255,255,.28)');
    g.fillStyle = grad;
    g.fillRect(x - 26, 0, 26, H);
    g.fillStyle = engine.recording ? '#ff7d98' : '#fff';
    g.fillRect(x - 1, 0, 2.500, H);
  }
}

// ---------- the frame loop ----------

const litTimers = new Map();
function light(cell, seconds) {
  cell.classList.add('lit');
  clearTimeout(litTimers.get(cell));
  litTimers.set(cell, setTimeout(() => cell.classList.remove('lit'), Math.max(110, Math.min(600, seconds * 1000))));
}

function frame() {
  requestAnimationFrame(frame);
  if (!engine.ready || !app.project) return;
  const lat = engine.ctx.outputLatency || 0;
  const cur = curTrack();
  for (const v of engine.drainViz(engine.now - lat)) {
    if (v.kind === 'note') {
      if (gridShown() && v.track === cur.id) {
        const cell = cellEl(v.r, v.c);
        if (cell) light(cell, v.d);
      }
      const pod = el.tracks.querySelector(`[data-track="${v.track}"]`);
      if (pod && !pod.classList.contains('hit')) {
        pod.classList.add('hit');
        setTimeout(() => pod.classList.remove('hit'), 110);
      }
    } else if (v.kind === 'count') {
      el.count.innerHTML = `<span>${v.n}</span>`;
    } else if (v.kind === 'step') {
      if (app.watch && app.follow && v.step % 16 === 0) followAction(v);
      if (v.step === 0) {
        el.count.innerHTML = '';
        if (v.seg.block !== app.nowBlock) {
          app.nowBlock = v.seg.block;
          if (engine.mode === 'song') { renderSections(); markSongColumn(); mapDirty = true; if (app.view === 'fx') renderTools(); }
        }
      }
      if (!el.steps.hidden) {
        const base = app.stepBar * 16;
        el.steps.querySelectorAll('.step').forEach((n, i) => n.classList.toggle('now', base + i === v.step));
      }
    } else if (v.kind === 'section') {
      renderSections(); renderSteps(); updateBadges(); updateHint();
      mapDirty = true;
    }
  }
  drawMap(engine.position());
}

// Follow the action: while watching the song, the bubbles tour the tracks
// that are playing, a few bars on each (about 8 seconds: 2 bars when slow, 4
// when fast), in a random order that visits each before any comes round again.
// When a new block brings news (a track coming in, or playing a different
// loop than before), the bubbles jump to it straight away: the melody first,
// then pads, bass, drums.
const NEWS_FIRST = { melody: 0, pads: 1, bass: 2, drums: 3 };
let tourBars = 0, tourBlock = null, toured = new Set();
function resetTour() { tourBars = 0; tourBlock = null; toured = new Set(); }
// the tracks playing in a song block (not resting, with notes, not left out by solo)
function playingIn(i) {
  const p = app.project, b = p.song[i];
  if (!b) return [];
  const sec = p.sections[b.sec];
  return p.tracks.filter((t) => (sec.ev[t.id] || []).length && !(b.off && b.off[t.id]) && !(engine.solo.size && !engine.solo.has(t.id)));
}
function watchTrack(id) {
  if (id === app.trackId) return;
  toured.add(id); tourBars = 0;
  selectTrack(id);
  if (el.grid.animate) el.grid.animate([{ opacity: 0.35, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'ease-out' });
}
function followAction(v) {
  const p = app.project, block = v.seg ? v.seg.block : -1;
  const now = playingIn(block);
  if (!now.length) return;
  // a new block: anything new in it?
  if (v.step === 0 && block !== tourBlock) {
    const before = tourBlock == null ? null : p.song[tourBlock], was = before ? playingIn(tourBlock) : null;
    tourBlock = block;
    if (was) {
      const loopOf = (b, t) => JSON.stringify(p.sections[b.sec].ev[t.id] || []);
      const news = now.filter((t) => !was.includes(t) || loopOf(before, t) !== loopOf(p.song[block], t))
        .sort((a, b) => (NEWS_FIRST[a.role] ?? 9) - (NEWS_FIRST[b.role] ?? 9));
      if (news.length && news[0].id !== app.trackId) { watchTrack(news[0].id); return; }
    }
  }
  tourBars++;
  const stay = Math.max(2, Math.min(4, Math.round(8 / (240 / p.bpm))));
  if (tourBars < stay && now.some((t) => t.id === app.trackId)) return;
  // the next stop: one not visited yet this round, at random
  let left = now.filter((t) => t.id !== app.trackId && !toured.has(t.id));
  if (!left.length) { toured = new Set([app.trackId]); left = now.filter((t) => t.id !== app.trackId); }
  if (left.length) watchTrack(left[Math.floor(Math.random() * left.length)].id);
  else tourBars = 0;
}
export function setWatch(on) {
  app.watch = on && app.view === 'song';
  resetTour();
  el.grid.hidden = !gridShown();
  el.song.hidden = !(app.view === 'song' && !app.watch);
  for (const pid of [...pointers.keys()]) releasePointer(pid);
  renderTools(); renderGrid(); fitGrid();
  if (!app.watch && app.view === 'song') renderSong();
}

// random blinks keep the bubbles alive without animating all of them
setInterval(() => {
  if (!gridShown() || document.hidden) return;
  const cells = el.grid.children;
  for (let i = 0; i < 2; i++) {
    const cell = cells[Math.floor(Math.random() * cells.length)];
    if (!cell) continue;
    cell.classList.add('blink');
    setTimeout(() => cell.classList.remove('blink'), 130);
  }
}, 1700);

// ---------- actions ----------

// ---------- tutorial video ----------

export function showTour() {
  const box = $('tour'), video = $('tour-video');
  try { localStorage.setItem('bubbloop.seenTour', '1'); } catch (e) { /* private mode */ }
  if (engine.playing) engine.stop();
  if (!video.src) video.src = 'media/tutorial.mp4';
  box.hidden = false;
  video.currentTime = 0;
  video.play().catch(() => {});
  const close = () => { video.pause(); box.hidden = true; };
  $('tour-close').onclick = close;
  video.onended = close;
}
export const tourOpen = () => !$('tour').hidden;
export const closeTour = () => { $('tour-video').pause(); $('tour').hidden = true; };

export function renderAll() {
  renderTop(); renderSections(); renderTransport(); renderTracks(); renderTools();
  renderGrid(); renderSteps(); renderFx(); renderMix(); renderSong();
  mapDirty = true;
}

export function afterEdit() {
  mapDirty = true;
  updateBadges();
  renderSteps();
  renderSections();
  renderTransport();
  if (app.view === 'play') renderTools();
  if (app.view === 'song') renderSong();
  touch();
}

export function selectTrack(id) {
  tip.done('tracks');
  app.trackId = id;
  renderTracks(); renderTools(); renderGrid(); renderSteps();
  if (app.view === 'mix') renderMix();
  if (app.fxTrack) renderFx();   // its own locks show on the pads
  mapDirty = true;
}

export function toggleMute(id) {
  const t = app.project.tracks.find((x) => x.id === id);
  S.setMuted(app.project, t, !S.isMuted(app.project, t));
  engine.refreshMutes();
  renderTracks();
  if (app.view === 'mix') renderMix();
  mapDirty = true;
  if (app.settings.haptics) haptic();
  touch();
}

// Solo: hear only the soloed tracks while mixing. It is for listening, so it
// is not saved with the song (and an export still has every track).
export function toggleSolo(id) {
  if (engine.solo.has(id)) engine.solo.delete(id); else engine.solo.add(id);
  engine.refreshMutes();
  renderMix();
  if (engine.solo.size === 1 && engine.solo.has(id)) tip.show('solo', 'only soloed tracks play. Tap solo again to hear them all', el.mix.querySelector(`[data-mixsolo="${id}"]`));
  if (app.settings.haptics) haptic();
}

export function setView(view) {
  app.view = view;
  if (view !== 'song') app.watch = false;
  if (view === 'song' && engine.mode !== 'song') { if (engine.playing) engine.stop(); engine.mode = 'song'; }
  if (view === 'play' && engine.mode !== 'loop') { if (engine.playing) engine.stop(); engine.mode = 'loop'; }
  engine.refreshMutes();
  el.grid.hidden = !gridShown();
  el.fx.hidden = view !== 'fx';
  el.mix.hidden = view !== 'mix';
  el.song.hidden = !(view === 'song' && !app.watch);
  el.tabs.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
  for (const pid of [...pointers.keys()]) releasePointer(pid);
  renderSections(); renderTransport(); renderTools(); renderSteps();
  fitGrid();
  if (view === 'mix') renderMix();
  if (view === 'song') renderSong();
  if (view === 'fx') renderFx();
  mapDirty = true;
}

export async function openProject(p) {
  saveNow();
  S.clearUndo();
  app.project = p;
  app.trackId = (p.tracks.find((t) => t.role === 'melody') || p.tracks[0]).id;
  app.songSel = -1;
  app.focus = { r: 0, c: 0 };
  engine.songFrom = 0;
  await engine.load(p);
  renderAll();
  touch();
}

function longPress(target, selector, handler) {
  let timer = null, fired = false;
  target.addEventListener('pointerdown', (e) => {
    const node = e.target.closest(selector);
    fired = false;
    if (!node) return;
    timer = setTimeout(() => { fired = true; handler(node, e); }, 480);
  });
  const cancel = () => clearTimeout(timer);
  target.addEventListener('pointerup', cancel);
  target.addEventListener('pointerleave', cancel);
  target.addEventListener('pointercancel', cancel);
  target.addEventListener('pointermove', (e) => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 8) cancel(); });
  target.addEventListener('click', (e) => { if (fired) { e.stopPropagation(); e.preventDefault(); fired = false; } }, true);
  target.addEventListener('contextmenu', (e) => e.preventDefault());
}

function bind() {
  $('btn-project').onclick = () => openSheets.project();
  $('btn-tempo').onclick = () => openSheets.tempo();
  $('btn-key').onclick = () => openSheets.key();
  if ($('btn-midi')) $('btn-midi').onclick = () => openSheets.midi();
  $('btn-export').onclick = () => openSheets.exporter();

  el.play.onclick = async () => {
    await engine.wake(app.project);
    if (engine.playing) engine.stop();
    else if (engine.mode === 'song' && !app.project.song.length) toast('Add a block to your song first');
    else engine.play();
  };
  el.rec.onclick = async () => {
    await engine.wake(app.project);
    if (engine.mode === 'song' && !app.project.song.length) { toast('Add a block to your song first'); return; }
    if (!engine.playing) engine.play({ record: true, countIn: true });
    else engine.setRecording(!engine.recording);
  };
  // the metronome: one tap, it clicks whenever the beat plays or records
  el.metro.onclick = () => {
    const p = app.project; p.metro = !p.metro; touch(); renderTransport();
    if (p.metro && engine.ready && !engine.playing) engine.g.click(engine.now + 0.02, true);
    toast(p.metro ? 'Metronome on' : 'Metronome off', 900);
  };
  el.undo.onclick = () => {
    if (S.undo(app.project)) { afterStructureChange(); toast('Undone'); }
  };
  el.bars.onclick = () => {
    const next = { 1: 2, 2: 4, 4: 8, 8: 1 }[curSection().bars];
    S.setBars(app.project, app.project.cur, next);
    afterEdit();
    toast(next > 1 ? `Loop is ${next} bars` : 'Loop is 1 bar');
  };

  el.sections.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.block != null) {
      app.songSel = +b.dataset.block;
      engine.songFrom = app.songSel;
      renderSections(); renderTools();
      toast(`Starts from block ${app.songSel + 1}`, 900);
      if (app.view === 'song') renderSong();
    } else if (b.dataset.sec === 'add') openSheets.addSection();
    else {
      engine.setSection(+b.dataset.sec);
      if (!engine.playing) afterStructureChange(false);
      else renderSections();
    }
  });
  longPress(el.sections, '[data-sec]:not(.add)', (node) => openSheets.section(+node.dataset.sec));

  el.tracks.addEventListener('click', (e) => {
    const mute = e.target.closest('[data-mute]');
    if (mute) { toggleMute(mute.dataset.mute); return; }
    const pod = e.target.closest('.pod');
    if (!pod) return;
    if (pod.dataset.track === 'add') openSheets.addTrack();
    else selectTrack(pod.dataset.track);
  });
  longPress(el.tracks, '.pod:not(.add)', (node) => openSheets.track(app.project.tracks.find((t) => t.id === node.dataset.track)));

  el.tools.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (!b) return;
    const p = app.project, t = curTrack(), tool = b.dataset.tool;
    if (tool === 'acc') { engine.acc = engine.acc === 0 ? 1 : engine.acc === 1 ? -1 : 0; renderTools(); }
    else if (tool === 'fxtarget') { app.fxTrack = !app.fxTrack; renderTools(); renderFx(); }
    else if (tool === 'inst') openSheets.instrument(t);
    else if (tool === 'sampler') openSheets.sampler(t);
    else if (tool === 'grooves') openSheets.grooves();
    else if (tool === 'drumsound') openSheets.drumSounds(t);
    else if (tool === 'chord') openSheets.chord();
    else if (tool === 'oct-' || tool === 'oct+') {
      t.oct = Math.max(-2, Math.min(2, t.oct + (tool === 'oct+' ? 1 : -1)));
      renderTools(); renderGrid(); touch();
    } else if (tool === 'steps') { app.stepsOn = !app.stepsOn; renderTools(); renderSteps(); updateBadges(); fitGrid(); }
    else if (tool === 'eraser') {
      app.eraser = !app.eraser;
      renderTools();
      el.grid.classList.toggle('erasing', app.eraser);
      if (app.eraser) toast('Tap a bubble to wipe its notes');
    } else if (tool === 'clear') {
      if (!S.trackEvents(p, p.cur, t.id).length) { toast('Nothing to clear here'); return; }
      S.clearTrack(p, p.cur, t.id);
      afterEdit();
      toast(`${t.name} cleared · undo to bring it back`);
    } else if (tool === 'redo') { if (S.redo(p)) { afterStructureChange(); toast('Redone'); } }
    else if (tool === 'clearfx-block') { const b = p.song[app.nowBlock >= 0 ? app.nowBlock : app.songSel]; if (b) { S.clearFxIn(p, b.fx); afterEdit(); renderTools(); toast('Block cleared · undo brings it back'); } }
    else if (tool === 'clearfx-sec') { S.clearFxIn(p, curSection().fx); afterEdit(); renderTools(); }
    else if (tool === 'clearfx') { S.clearFx(p, p.cur); afterEdit(); renderTools(); }
    else if (tool === 'watch') setWatch(true);
    else if (tool === 'watch-off') setWatch(false);
    else if (tool === 'follow') {
      app.follow = !app.follow; resetTour();
      try { localStorage.setItem('bubbloop.follow', app.follow ? '1' : '0'); } catch (e) { /* private mode */ }
      renderTools();
      if (app.follow) toast('The bubbles tour the tracks, and jump to anything new');
    }
    else if (tool.startsWith('blk-')) blockTool(tool);
  });

  el.steps.addEventListener('click', (e) => {
    const b = e.target.closest('[data-step]');
    if (!b) return;
    const sec = curSection();
    if (b.dataset.step === 'len') app.stepLen = { 24: 48, 48: 96, 96: 192, 192: 384, 384: 24 }[app.stepLen];
    else if (b.dataset.step === 'prev') app.stepBar = (app.stepBar + sec.bars - 1) % sec.bars;
    else if (b.dataset.step === 'next') app.stepBar = (app.stepBar + 1) % sec.bars;
    else {
      const t = curTrack();
      const on = S.toggleStep(app.project, app.project.cur, t, app.focus.r, app.focus.c, +b.dataset.step, STEP, app.stepLen);
      if (on && !engine.playing && engine.ready) {
        engine.g.playCell(t, app.focus.r, app.focus.c, t.role === 'drums' ? undefined : S.chordOf(t, app.focus.c), 0.8, engine.now, 0.25);
      }
      if (app.settings.haptics) haptic();
      afterEdit();
      return;
    }
    renderSteps();
  });

  el.tabs.addEventListener('click', (e) => {
    const b = e.target.closest('.tab');
    if (b) setView(b.dataset.view);
  });

  bindGrid(); bindFx(); bindMix(); bindSong();

  engine.on((type) => {
    if (type === 'transport') { renderTransport(); renderSections(); if (app.watch) renderTools(); if (app.view === 'song') markSongColumn(); mapDirty = true; }
    else if (type === 'edit') { mapDirty = true; updateBadges(); updateHint(); touch(); if (!el.steps.hidden) renderSteps(); el.undo.toggleAttribute('disabled', !S.canUndo()); }
    else if (type === 'section' || type === 'queue') renderSections();
    else if (type === 'songend') toast('That is the whole song!');
  });

  window.addEventListener('resize', () => { mapDirty = true; fitGrid(); });
  if (window.ResizeObserver) new ResizeObserver(fitGrid).observe(el.stage);
  window.addEventListener('blur', releaseAllPointers);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAllPointers(); });
  document.addEventListener('visibilitychange', () => {
    // coming back to the app: wake the audio so the first tap is not swallowed
    if (!document.hidden && engine.ctx && engine.ctx.state !== 'running') engine.ctx.resume().catch(() => {});
  });
  onBack(() => {
    if (tourOpen()) { closeTour(); return true; }
    if (sheetIsOpen()) { closeSheet(); return true; }
    if (app.watch) { setWatch(false); return true; }
    if (app.view !== 'play') { setView('play'); return true; }
    if (engine.playing) { engine.stop(); return true; }
    saveNow();
    exitApp();
    return true;
  });
  onPause(() => { engine.suspend(); saveNow(); });
  window.addEventListener('keydown', async (e) => {
    if (e.key === 'Escape' && sheetIsOpen()) { closeSheet(); return; }
    if (e.target && e.target.closest && e.target.closest('input, textarea, select')) return;
    if (sheetIsOpen()) return;
    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      await engine.wake(app.project);
      if (engine.playing) engine.stop();
      else if (engine.mode === 'song' && !app.project.song.length) toast('Add a block to your song first');
      else engine.play();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) { if (S.redo(app.project)) { afterStructureChange(); toast('Redone'); } }
      else if (S.undo(app.project)) { afterStructureChange(); toast('Undone'); }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      if (S.redo(app.project)) { afterStructureChange(); toast('Redone'); }
    }
  });
}

function blockTool(tool) {
  const p = app.project, i = app.songSel, b = p.song[i];
  if (!b) return;
  if (tool === 'blk-sec') { S.pushUndo(p); b.sec = (b.sec + 1) % p.sections.length; }
  else if (tool === 'blk-rep') { S.pushUndo(p); b.rep = { 1: 2, 2: 4, 4: 8, 8: 1 }[b.rep] || 1; }
  else if (tool === 'blk-left') app.songSel = S.moveBlock(p, i, -1);
  else if (tool === 'blk-right') app.songSel = S.moveBlock(p, i, 1);
  else if (tool === 'blk-copy') { openSheets.copyBlock(i); return; }
  else if (tool === 'blk-del') { S.removeBlock(p, i); app.songSel = Math.min(i, p.song.length - 1); }
  engine.songFrom = Math.max(0, app.songSel);
  renderSong(); renderTools(); renderSections(); renderTransport(); touch();
}

// After undo/redo or anything that may have changed tracks and sections.
export function afterStructureChange(resync = true) {
  const p = app.project;
  if (!p.tracks.some((t) => t.id === app.trackId)) app.trackId = p.tracks[0].id;
  if (resync) {
    engine.syncAll();
    if (engine.g) for (const id of [...engine.g.channels.keys()]) if (!p.tracks.some((t) => t.id === id)) engine.removeTrack(id);
  }
  app.songSel = Math.min(app.songSel, p.song.length - 1);
  renderAll();
  touch();
}

// ---------- boot ----------

// A beat sent from Pop Pads (same website, so same storage): it waits in
// IndexedDB and is opened as a new song when Boba starts with ?from=pop.
// A song handed over by a sister app on this site (Pop Pads, Cozy Chords):
// it waits in IndexedDB under the app's name, given as ?from=pop or ?from=chords.
let backFromCozy = null;
async function fromPopPads() {
  const from = new URLSearchParams(location.search).get('from');
  if (!['pop', 'chords', 'chords-back', 'pop-back'].includes(from)) return null;
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* fine */ }
  const file = await new Promise((resolve) => {
    try {
      const req = indexedDB.open('bubble-handoff', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('songs');
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const store = req.result.transaction('songs', 'readwrite').objectStore('songs'), get = store.get(from);
        get.onsuccess = () => { store.delete(from); resolve(get.result && get.result.file); };
        get.onerror = () => resolve(null);
      };
    } catch (e) { resolve(null); }
  });
  if (!file) return null;
  // a take (Cozy Chords) or a beat (Pop Pads) coming back goes into the song it was made for
  if (from.endsWith('-back')) {
    const r = await takeBack(file);
    if (r) { backFromCozy = r; return r.project; }
    toast('That song is not on this device any more', 3000);
    return null;
  }
  await unpackSamples(file.samples);
  delete file.samples;
  const p = S.repair(file);
  if (p) S.saveProject(p);
  return p;
}

// Small speakers: on by default on a phone (its speaker cannot play the
// deepest bass), off elsewhere; the setting overrides either way.
function smallSpeakers(st) {
  if (st.small === 'on') return true;
  if (st.small === 'off') return false;
  return matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
}
window.bubbloopSmall = smallSpeakers;

async function boot() {
  mountIcons();
  $('logo-bubbles').innerHTML = [0, 1, 2, 3, 4].map((i) => `<div class="bub hue-${i}" style="--bob:${2.600 + i * 0.4}s;--delay:${-i * 0.7}s"><div class="orb"><div class="face">${FACE}</div></div></div>`).join('');
  const popped = await fromPopPads().catch(() => null);
  app.project = popped || S.loadLast() || S.newProject();
  app.trackId = backFromCozy && backFromCozy.added.length ? backFromCozy.added[0].id : popped ? popped.tracks[0].id : (app.project.tracks.find((t) => t.role === 'melody') || app.project.tracks[0]).id;
  engine.tapOffset = (app.settings.tapOffset || 0) / 1000;
  engine.smooth = app.settings.smooth || 'auto';
  engine.small = smallSpeakers(app.settings);
  engine.localSound = !app.settings.midi || app.settings.midi.localSound !== false;
  engine.project = app.project;
  bind();
  el.app.hidden = false;
  renderAll();
  try { renderMidiButton(); } catch (e) { /* MIDI UI unavailable */ }
  fitGrid();
  requestAnimationFrame(frame);
  try {
    if (midi.supported && !isNative) midi.connect().catch(() => {});
  } catch (e) { /* Web MIDI unavailable */ }

  // no start screen: the first tap on a bubble wakes the sound (the root bubbles glow)
  el.splash.classList.add('gone');
  unlockAudio(() => engine.ctx);
  tip.glow('#grid .cell.root .orb', '#grid .cell');
  if (backFromCozy) {
    const r = backFromCozy, what = r.from === 'pop' ? 'Pop beat' : 'Cozy take';
    toast(`Your ${what} is in loop ${r.label}${r.added.length ? `: ${r.added.map((t) => t.name).join(', ')}` : ''}${r.muted ? ` (${r.muted.name} is asleep there)` : ''}`, 5000);
  }
  else if (popped) toast('Your Pop Pads beat is in: the drums are the Pop Pads track', 4000);
  window.bubbloop = app;       // handy for tests and tinkering
  goOffline();
}

boot();
