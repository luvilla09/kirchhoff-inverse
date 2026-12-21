/** Page controller: wires the core simulator and optimiser to the drawing surface. */

import { Real } from '../core/algebra.js';
import { assemble } from '../core/transient.js';
import { makeProblem, solveAsync, snapToE12, identifiability, fitCircuitAsync, rankCircuits, toleranceBand } from '../core/optimize.js';
import { restingVoltage, restIsFixed, gapReport } from '../core/diagnose.js';
import { parseNetlist, toSpice } from '../core/netlist.js';
import { frequencyResponse, logSpace } from '../core/ac.js';
import { formatEng, parseEng, nearestE12 } from '../core/units.js';
import { runChecks } from '../core/verify.js';
import { PRESETS, STEPS, OVERSAMPLE, V_STEP, DEFAULT_AXES, DEFAULT_NETLIST } from '../presets.js';
import { Scope } from './scope.js';
import { Schematic } from './schematic.js';
import { lineChart } from './charts.js';
import { COLORS } from './theme.js';

const $ = (id) => document.getElementById(id);
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
/** Wait until the browser has actually painted, so a message is visible before heavy work starts. */
const painted = async () => {
  await frame();
  await frame();
};
const volts = (x) => formatEng(x, 'V');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const MIN_SKETCH = 20; // samples needed before a sketch is worth fitting
const BODE_FREQS = logSpace(10, 1e6, 201);
/** A pause that respects "skip" and reduced-motion settings. */
const pause = (ms) => (reducedMotion.matches || state.skip ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms)));

const state = {
  preset: null,
  circuit: null,
  params: [],
  T: 5e-3,
  axes: DEFAULT_AXES,
  level: V_STEP,
  target: new Float64Array(STEPS).fill(NaN),
  optimizer: 'lm',
  tolerance: false,
  busy: false,
  skip: false,
  history: [], // RMS error after each optimiser step
  shown: 0,
  hover: null,
  stamps: {},
};

// ---------- helpers ----------

const values = () => Object.fromEntries(state.params.map((p) => [p.name, p.value]));
const colorAt = (i) => COLORS.parts[i % COLORS.parts.length];
const colorOf = (name) => colorAt(state.params.findIndex((p) => p.name === name));
const sketchSize = () => state.target.reduce((n, v) => n + (Number.isFinite(v) ? 1 : 0), 0);
const span = () => state.axes.vMax - state.axes.vMin;

function problem() {
  return makeProblem({
    circuit: state.circuit,
    probe: state.preset.probe,
    T: state.T,
    steps: STEPS,
    params: state.params,
    target: state.target,
    oversample: OVERSAMPLE,
  });
}

/** The small status light above the screen, like a scope's run/stop indicator. */
function setState(kind, label) {
  const node = $('state');
  node.dataset.kind = kind;
  node.lastElementChild.textContent = label;
}

function syncReadouts() {
  $('vdiv').textContent = `${state.axes.vDiv} V/div`;
  $('tdiv').textContent = `${formatEng(state.T / 10, 's', { trim: true })}/div`;
  $('level').textContent = `${state.level} V input`;
}

const IDLE_HINT = 'Draw the output you want on the screen, or load the example sketch. Then press “Find the parts”.';
const SKETCH_HINT = 'Sketch ready. Press “Find the parts”, or “Pick the circuit for me” to try the built-in circuits.';

/**
 * The status line. `tag` marks text that goes out of date when the design changes:
 * 'result' for the outcome of a search, 'edit' for a note about a typed value.
 */
function say(text, kind = '', tag = '') {
  const node = $('status');
  node.textContent = text;
  node.className = `status ${kind}`.trim();
  state.statusTag = tag;
}

/** After a part or the time axis changes, a search result no longer describes what is on screen. */
function retireStatus() {
  if (state.statusTag === 'result') {
    say(scope.hasSketch ? 'The design changed since that search. Press “Find the parts” to fit the sketch again.' : IDLE_HINT);
  } else if (state.statusTag === 'edit') {
    say(scope.hasSketch ? SKETCH_HINT : IDLE_HINT);
  }
}

function commit(v) {
  for (const p of state.params) if (v[p.name] !== undefined) p.value = v[p.name];
}

const toSlider = (p) => Math.round((1000 * Math.log(p.value / p.min)) / Math.log(p.max / p.min));
const fromSlider = (p, s) => p.min * (p.max / p.min) ** (s / 1000);

// ---------- scope and schematic ----------

const scope = new Scope($('scope'), {
  steps: STEPS,
  onSketchStart() {
    scope.clearGhosts();
    state.history = [];
    drawLoss();
    setState('ready', 'Sketching');
  },
  onSketchEnd() {
    refresh();
    setState('ready', 'Sketch ready');
    say('Sketch updated. Press “Find the parts”, or “Pick the circuit for me” to try all of them.');
  },
});

const schematic = new Schematic($('schematic'), { onHover: setHover });

// ---------- rendering ----------

function buildCircuitNav() {
  const nav = $('circuits');
  for (const { id, name } of [...PRESETS, { id: 'custom', name: 'Your own netlist' }]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = name;
    b.dataset.id = id;
    b.addEventListener('click', () => selectPreset(id));
    nav.append(b);
  }
}

function buildRows() {
  const box = $('parts');
  box.replaceChildren();
  state.params.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'part';
    row.dataset.name = p.name;
    row.style.setProperty('--c', colorAt(i));

    const name = document.createElement('span');
    name.className = 'part-name';
    name.textContent = p.name;

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'part-slider';
    slider.min = '0';
    slider.max = '1000';
    slider.step = '1';
    slider.setAttribute('aria-label', `${p.name} value`);
    slider.addEventListener('input', () => {
      p.value = fromSlider(p, Number(slider.value));
      afterEdit();
    });

    const text = document.createElement('input');
    text.type = 'text';
    text.className = 'part-value';
    text.spellcheck = false;
    text.autocomplete = 'off';
    text.setAttribute('aria-label', `${p.name} value, for example ${p.unit === 'Ω' ? '4.7k' : p.unit === 'F' ? '100n' : '22m'}`);
    const apply = () => {
      const x = parseEng(text.value);
      let note = null;
      if (!Number.isFinite(x) || x <= 0) {
        note = `“${text.value}” is not a value I can read. Type something like 4.7k, 100n or 22m.`;
      } else {
        const clamped = Math.min(p.max, Math.max(p.min, x));
        p.value = clamped;
        if (clamped !== x) note = `${p.name} is limited to ${formatEng(p.min, p.unit, { trim: true })} – ${formatEng(p.max, p.unit, { trim: true })}.`;
      }
      text.blur();
      afterEdit();
      if (note) say(note, 'warn', 'edit');
    };
    text.addEventListener('focus', () => text.select());
    text.addEventListener('change', apply);
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') apply();
    });

    const lock = document.createElement('button');
    lock.type = 'button';
    lock.className = 'part-lock';
    lock.title = 'Fixed parts keep their value. Free parts are solved for.';
    lock.addEventListener('click', () => {
      p.locked = !p.locked;
      afterEdit();
    });

    row.append(name, slider, text, lock);
    // the matrix lights up for a pointer, for keyboard focus, and stays lit after a tap
    row.addEventListener('pointerenter', () => setHover(p.name));
    row.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') setHover(null);
    });
    row.addEventListener('focusin', () => setHover(p.name));
    row.addEventListener('focusout', () => setHover(null));
    box.append(row);
  });
}

function syncRows() {
  for (const row of $('parts').children) {
    const p = state.params.find((q) => q.name === row.dataset.name);
    const [, slider, text, lock] = row.children;
    slider.value = String(toSlider(p));
    if (document.activeElement !== text) text.value = formatEng(p.value, p.unit);
    lock.textContent = p.locked ? 'fixed' : 'free';
    lock.setAttribute('aria-pressed', String(p.locked));
    lock.setAttribute('aria-label', `${p.name} is ${p.locked ? 'fixed' : 'free'}. Press to change.`);
    slider.disabled = text.disabled = lock.disabled = state.busy;
  }
}

function setHover(name) {
  state.hover = name;
  schematic.highlight(name);
  for (const row of $('parts').children) row.classList.toggle('is-hot', row.dataset.name === name);
  const hits = name ? state.stamps[name] : null;
  for (const td of $('matrix').querySelectorAll('td')) {
    const hit = !!hits && hits.has(td.dataset.rc);
    td.classList.toggle('hit', hit);
    if (hit) td.style.setProperty('--c', colorOf(name));
  }
}

function drawMatrix() {
  const h = state.T / (STEPS * OVERSAMPLE);
  const stamps = {};
  const { A } = assemble(Real, state.circuit, values(), h, 'trap', (el, r, c) => {
    (stamps[el.name] ??= new Set()).add(`${r},${c}`);
  });
  state.stamps = stamps;
  const nN = state.circuit.nodeCount - 1;
  const unknowns = state.circuit.unknowns();
  const rowLabels = [
    ...state.circuit.nodeNames.slice(1).map((n) => `currents at ${n}`),
    ...state.circuit.sources.map((s) =>
      s.nodes[1] === 'gnd' ? `${s.name} sets v(${s.nodes[0]})` : `${s.name} sets v(${s.nodes[0]}) − v(${s.nodes[1]})`,
    ),
  ];

  const table = document.createElement('table');
  table.className = 'matrix';
  const head = table.createTHead().insertRow();
  head.append(document.createElement('th'));
  for (const u of unknowns) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = u;
    head.append(th);
  }
  const body = table.createTBody();
  A.forEach((row, r) => {
    const tr = body.insertRow();
    const th = document.createElement('th');
    th.scope = 'row';
    th.textContent = rowLabels[r];
    tr.append(th);
    row.forEach((v, c) => {
      const td = tr.insertCell();
      td.dataset.rc = `${r},${c}`;
      if (v === 0) {
        td.textContent = '0';
        td.className = 'zero';
      } else {
        td.textContent = r >= nN || c >= nN ? String(v).replace('-', '−') : formatEng(v, 'S');
      }
    });
  });
  $('matrix').replaceChildren(table);
  $('matrix-note').textContent = `A·x = z at a time step of ${formatEng(h, 's')}. Point at a part, tap it or tab to it, to see the entries it stamps. Capacitors appear as 2C/h, inductors as h/2L.`;
  if (state.hover) setHover(state.hover);
}

function drawSens(prob, ev) {
  const series = prob.free.map((pi, j) => ({ ys: ev.sens[j], color: colorAt(pi), width: 2 }));
  lineChart($('sens'), {
    series,
    unit: 'V',
    xTicks: [{ at: 0, label: '0' }, { at: 0.5, label: formatEng(state.T / 2, 's', { trim: true }) }, { at: 1, label: formatEng(state.T, 's', { trim: true }) }],
    empty: 'Set a part to “free” to see how it moves the output.',
  });
  const note = $('sens-note');
  note.replaceChildren();
  if (!prob.k) {
    note.textContent = 'Every part is fixed.';
    return;
  }
  note.append('Change in the output at each instant if ');
  prob.free.forEach((pi, j) => {
    const s = document.createElement('span');
    s.className = 'swatch';
    s.style.setProperty('--c', colorAt(pi));
    s.textContent = state.params[pi].name;
    note.append(j ? (j === prob.k - 1 ? ' or ' : ', ') : '', s);
  });
  note.append(' grew by a factor of e. These are exact derivatives, carried through every time step by dual numbers.');
}

/** Gain against frequency, from the same circuit equations solved on complex numbers. */
function drawBode() {
  let resp = [];
  try {
    resp = frequencyResponse(state.circuit, values(), state.preset.probe, BODE_FREQS);
  } catch {
    resp = [];
  }
  const db = resp.map((r) => Math.max(-80, r.db));
  const top = resp.length ? Math.max(20, 20 * Math.ceil((Math.max(...db) + 0.01) / 20)) : 20;
  lineChart($('bode'), {
    series: [{ ys: db, color: COLORS.trace, width: 2 }],
    yRange: [-80, top],
    yStep: 20,
    tickFormat: (t) => `${String(t).replace('-', '−')} dB`,
    xTicks: [0, 1, 2, 3, 4, 5].map((d) => ({ at: d / 5, label: d === 0 || d === 2 || d === 5 ? formatEng(10 ** (d + 1), 'Hz', { trim: true }) : '' })),
    empty: 'No response to show for this circuit.',
  });
  const note = $('bode-note');
  if (!resp.length) {
    note.textContent = '';
    return;
  }
  let peak = 0;
  resp.forEach((r, i) => {
    if (r.db > resp[peak].db + 1e-9) peak = i;
  });
  const dB = (x) => `${(Math.abs(x) < 0.05 ? 0 : x).toFixed(1).replace('-', '−')} dB`;
  let text = peak === 0 ? `Gain at low frequency ${dB(resp[0].db)}.` : `Peak ${dB(resp[peak].db)} at ${formatEng(resp[peak].f, 'Hz')}.`;
  const down = resp.findIndex((r, i) => i > peak && r.db <= resp[peak].db - 3);
  if (down > 0) text += ` Down 3 dB from that by ${formatEng(resp[down].f, 'Hz')}.`;
  note.textContent = `${text} Gain for a sine-wave input, found by running the same circuit equations on complex numbers.`;
}

function drawLoss() {
  const n = state.history.length;
  lineChart($('loss'), {
    series: [{ ys: state.history.slice(0, state.shown), color: COLORS.trace, width: 2, span: n }],
    yLog: true,
    unit: 'V',
    dots: true,
    xTicks: n > 1 ? [{ at: 0, label: 'start' }, { at: 1, label: `step ${n - 1}` }] : [],
    empty: 'Press “Find the parts” to watch the error fall.',
  });
}

/** Re-simulate with the current values and redraw everything that depends on them. */
function refresh() {
  const prob = problem();
  let ev;
  try {
    ev = prob.evaluate(prob.uFromValues(values()));
  } catch (err) {
    say(err.message, 'bad');
    return null;
  }
  let toleranceNote = '';
  scope.setBand(null);
  if (state.tolerance) {
    try {
      const band = toleranceBand({
        circuit: state.circuit,
        probe: state.preset.probe,
        T: state.T,
        steps: STEPS,
        values: values(),
        oversample: OVERSAMPLE,
      });
      scope.setBand(band.mid, band.half);
      toleranceNote = ` If every part is off by up to 5 %, the output moves by at most ${volts(band.worst)}.`;
    } catch {
      scope.setBand(null);
    }
  }
  scope.setTrace(ev.y);
  scope.draw();
  schematic.update(state.params);
  syncRows();
  $('derived').textContent = state.preset.derived(values()) + toleranceNote;
  $('rms').textContent = prob.M ? volts(Math.sqrt(ev.loss)) : '–';
  drawSens(prob, ev);
  drawBode();
  drawMatrix();
  return { prob, ev };
}

function afterEdit() {
  state.history = [];
  state.shown = 0;
  scope.clearGhosts();
  refresh();
  drawLoss();
  setState('ready', scope.hasSketch ? 'Sketch ready' : 'Ready');
  retireStatus();
}

function setBusy(busy) {
  state.busy = busy;
  scope.enabled = !busy;
  $('solve').textContent = busy ? 'Skip the animation' : 'Find the parts';
  for (const id of ['snap', 'auto', 'spice', 'demo', 'example', 'clear', 'span', 'method', 'tol', 'recheck', 'netlist', 'apply-netlist']) {
    $(id).disabled = busy;
  }
  $('solve').disabled = false;
  for (const b of $('circuits').children) b.disabled = busy;
  syncRows();
}

// ---------- circuits ----------

function customPreset(parsed) {
  const unknowns = parsed.circuit.unknowns().length;
  return {
    id: 'custom',
    name: 'Your own netlist',
    blurb: 'Any network of resistors, capacitors, inductors and step sources. The same solver handles it.',
    T: 2e-3,
    axes: DEFAULT_AXES,
    level: parsed.level,
    build: () => parsed.circuit,
    probe: parsed.probe,
    params: parsed.params,
    example: null,
    schematic: null,
    derived: () => `${parsed.circuit.elements.length} parts, ${unknowns} unknowns in A·x = z, output at node “${parsed.probe[0]}”.`,
  };
}

/** Does the current sketch fit inside these voltage axes? */
function sketchFits(axes) {
  for (const v of state.target) if (Number.isFinite(v) && (v > axes.vMax || v < axes.vMin)) return false;
  return true;
}

/**
 * Switch circuit. Returns false (and changes nothing) if a custom netlist does not parse.
 * @param opts.keepSketch keep the drawn target and the time span
 * @param opts.quiet      do not replace the status message
 */
function selectPreset(id, { keepSketch = false, quiet = false } = {}) {
  let preset;
  if (id === 'custom') {
    try {
      preset = customPreset(parseNetlist($('netlist').value));
    } catch (err) {
      $('netlist-box').classList.remove('is-hidden');
      say(err.message, 'bad');
      setState('warn', 'Fix the netlist');
      return false;
    }
  } else {
    preset = PRESETS.find((p) => p.id === id) ?? PRESETS[0];
  }
  const firstCustom = id === 'custom' && state.preset?.id !== 'custom';
  state.preset = preset;
  state.circuit = preset.build();
  state.params = preset.params.map((p) => ({ ...p }));
  state.level = preset.level ?? V_STEP;
  if (!keepSketch) {
    state.target.fill(NaN);
    if (id !== 'custom' || firstCustom) state.T = preset.T;
  }
  state.axes = sketchFits(preset.axes) ? preset.axes : DEFAULT_AXES;
  state.history = [];
  state.shown = 0;

  for (const b of $('circuits').children) b.setAttribute('aria-pressed', String(b.dataset.id === preset.id));
  $('circuit-name').textContent = preset.name;
  $('circuit-blurb').textContent = preset.blurb;
  $('span').value = String(state.T);
  $('schematic').classList.toggle('is-hidden', !preset.schematic);
  $('netlist-box').classList.toggle('is-hidden', id !== 'custom');
  if (preset.schematic) {
    schematic.render(preset, state.circuit, Object.fromEntries(state.params.map((p, i) => [p.name, colorAt(i)])));
  } else {
    schematic.clear();
  }
  buildRows();
  scope.clearGhosts();
  scope.setTarget(state.target);
  scope.configure({ T: state.T, ...state.axes, level: state.level });
  syncReadouts();
  refresh();
  drawLoss();
  setState('ready', scope.hasSketch ? 'Sketch ready' : 'Ready');
  if (!quiet) {
    say(
      id === 'custom'
        ? 'Netlist loaded. Edit it and press “Use this netlist”, then draw the output you want or load the example sketch.'
        : 'Draw the output you want on the screen, or load the example sketch. Then press “Find the parts”.',
    );
  }
  return true;
}

/** A wobbly "hand-drawn" curve made from a hidden set of values, so the demo is repeatable. */
function loadExample() {
  const preset = state.preset;
  const custom = preset.id === 'custom';
  if (!custom) state.T = preset.T;
  state.axes = preset.axes;
  $('span').value = String(state.T);
  scope.configure({ T: state.T, ...state.axes });
  syncReadouts();

  // Presets carry hidden values. For a custom netlist, move every free part away from its start.
  const factors = [1.9, 0.55, 1.6, 0.7, 2.4, 0.45, 1.3, 0.8];
  let f = 0;
  const hidden = preset.params.map((p) => {
    let value = preset.example?.[p.name] ?? p.value;
    if (custom && !p.locked) value = Math.min(p.max, Math.max(p.min, p.value * factors[f++ % factors.length]));
    return { ...p, value };
  });
  const prob = makeProblem({
    circuit: state.circuit,
    probe: preset.probe,
    T: state.T,
    steps: STEPS,
    params: hidden,
    target: state.target,
    oversample: OVERSAMPLE,
  });
  const y = prob.simulateReal(Object.fromEntries(hidden.map((p) => [p.name, p.value])));
  const phase = (custom ? PRESETS.length : PRESETS.indexOf(preset)) * 1.7;
  for (let i = 0; i < STEPS; i++) {
    const x = i / STEPS;
    const wobble =
      0.004 * Math.sin(2 * Math.PI * 2.3 * x + 0.6 + phase) +
      0.0026 * Math.sin(2 * Math.PI * 6.1 * x + 1.9 + 2 * phase) +
      0.0018 * Math.sin(2 * Math.PI * 13.7 * x + 4.0 + 3 * phase);
    const v = y[i] + span() * wobble * Math.min(1, i / 10);
    state.target[i] = Math.min(state.axes.vMax, Math.max(state.axes.vMin, v));
  }
  afterEdit();
  say('Example sketch loaded: a slightly wobbly hand-style curve. Press “Find the parts”.');
}

function clearSketch() {
  state.target.fill(NaN);
  afterEdit();
  say('Sketch cleared. Draw the output you want on the screen.');
}

// ---------- solving ----------

async function replay(prob, result, start) {
  scope.clearGhosts();
  scope.setBand(null);
  if (reducedMotion.matches) return;

  // 1. the sweep: a sample of the candidates that were tried
  const sweep = [...result.scanned].sort((a, b) => a.order - b.order).slice(0, 42);
  for (let i = 0; i < sweep.length && !state.skip; i += 2) {
    scope.addGhost(sweep[i].y, 'scan');
    if (sweep[i + 1]) scope.addGhost(sweep[i + 1].y, 'scan');
    scope.draw();
    await frame();
  }

  // 2. the refinement: glide through every accepted optimiser step
  const path = [prob.uFromValues(start), ...result.history.map((h) => h.u)];
  const isAdam = result.stats.optimizer === 'adam';
  const stride = isAdam ? 3 : 1;
  const framesPer = isAdam ? 1 : 11;
  for (let s = 0; s < path.length - 1 && !state.skip; s += stride) {
    const next = Math.min(path.length - 1, s + stride);
    for (let f = 1; f <= framesPer && !state.skip; f++) {
      const a = f / framesPer;
      const ease = a * a * (3 - 2 * a);
      const u = path[s].map((x, j) => x + (path[next][j] - x) * ease);
      const v = prob.valuesFromU(u);
      commit(v);
      scope.setTrace(prob.simulateReal(v));
      if (f === framesPer) {
        if (!isAdam || next % 15 === 0) scope.addGhost(scope.trace, 'step');
        state.shown = next;
        drawLoss();
      }
      scope.draw();
      schematic.update(state.params);
      syncRows();
      $('derived').textContent = state.preset.derived(v);
      await frame();
    }
  }
  scope.clearGhosts('scan');
}

/** Play a finished solve on screen, then commit its values. */
async function animateSolve(prob, start, result) {
  state.history = result.history.map((h) => Math.sqrt(h.loss));
  state.shown = 0;
  drawLoss();
  await replay(prob, result, start);
  commit(result.values);
  state.shown = state.history.length;
  setBusy(false);
  const after = refresh();
  drawLoss();
  return after;
}

/**
 * Honest caveats about a fit: an under-determined answer, or a sketch the circuit cannot follow.
 * `bestRms` is set after a search over every circuit: the smallest error any of them reached.
 */
function verdict(result, after, { bestRms = null } = {}) {
  const id = after ? identifiability(after.prob, after.ev) : { determined: true, flat: [] };
  if (!id.determined && id.flat.length > 1) {
    const names = id.flat.map((e) => e.name);
    return {
      kind: 'warn',
      note: ` Note: ${names.slice(0, -1).join(', ')} and ${names.at(-1)} cannot be told apart from this sketch, because only a combination of them shapes the output. This is one of many equally good answers. Fix one of them to get a single answer.`,
    };
  }
  // A real circuit cannot draw every curve. Say so, and say which part of the sketch is out of reach.
  const probe = state.preset.probe;
  const now = values();
  const rest = restingVoltage(state.circuit, now, probe);
  const gap = gapReport(state.target, result.final.y, rest);
  if (gap.matched) return { kind: '', note: '' };
  const lead = ' This is the closest this circuit can get, not an exact copy.';
  if (gap.kind === 'level') {
    const free = state.params.filter((p) => !p.locked).map((p) => p.name);
    const at = Math.abs(rest) < 5e-4 ? '0 V' : volts(rest);
    const why = restIsFixed(state.circuit, now, probe, free)
      ? `with this input the circuit always comes to rest at ${at}, whatever its parts. Let the end of your curve settle at ${at} to close the gap`
      : `the closest this circuit gets comes to rest at ${at}`;
    return {
      kind: 'warn',
      note: `${lead} Your sketch levels off near ${volts(gap.sketchLevel)}, but ${why}. The shaded area is what is left over.`,
    };
  }
  let next = ' Redraw that part, or press “Pick the circuit for me”.';
  if (bestRms !== null) next = bestRms > gap.limit ? ' None of the built-in circuits follows it closely.' : '';
  return { kind: 'warn', note: `${lead} The shaded area is the part of your drawing it cannot follow.${next}` };
}

function finish(text, v) {
  setState(v.kind === 'warn' ? 'warn' : 'ok', v.kind === 'warn' ? 'Best fit' : 'Matched');
  say(text + v.note, v.kind, 'result');
}

async function findParts() {
  if (state.busy) {
    state.skip = true;
    return;
  }
  const prob = problem();
  if (prob.M < MIN_SKETCH) {
    say('There is no sketch to match yet. Draw a curve on the screen, or load the example sketch.', 'warn');
    return;
  }
  if (prob.k === 0) {
    say('Every part is fixed, so there is nothing to solve for. Set at least one part to “free”.', 'warn');
    return;
  }
  state.skip = false;
  setBusy(true);
  setState('busy', 'Searching');
  say('Searching…');
  await painted();

  const start = values();
  let result;
  try {
    // in slices, so the page keeps painting and listening while it searches
    result = await solveAsync(prob, start, { optimizer: state.optimizer });
  } catch (err) {
    commit(start);
    setBusy(false);
    setState('warn', 'Stopped');
    say(`The solver stopped: ${err.message}`, 'bad');
    return;
  }
  const after = await animateSolve(prob, start, result);
  const method = result.stats.optimizer === 'adam' ? 'Adam' : 'Levenberg–Marquardt';
  finish(
    `Found in ${Math.round(result.stats.ms)} ms: a sweep of ${result.stats.realSims} candidates, then ${result.stats.iterations} ${method} step${result.stats.iterations === 1 ? '' : 's'}. RMS error ${volts(Math.sqrt(result.final.loss))}.`,
    verdict(result, after),
  );
}

/** Fit every built-in circuit to the sketch and switch to the simplest one that fits. */
async function pickCircuit() {
  if (state.busy) return;
  if (sketchSize() < MIN_SKETCH) {
    say('There is no sketch to match yet. Draw a curve on the screen, or load the example sketch.', 'warn');
    return;
  }
  state.skip = false;
  setBusy(true);
  setState('busy', 'Comparing');
  scope.clearGhosts();
  scope.setBand(null);

  // One circuit at a time, so the page stays alive and each best attempt appears on screen.
  let ms = 0;
  const fits = [];
  try {
    for (const [i, p] of PRESETS.entries()) {
      say(`Trying ${p.name} (${i + 1} of ${PRESETS.length})…`);
      await painted();
      const fit = await fitCircuitAsync(
        { id: p.id, circuit: p.build(), probe: p.probe, params: p.params.map((q) => ({ ...q })) },
        { T: state.T, steps: STEPS, target: state.target, oversample: OVERSAMPLE },
      );
      ms += fit.result.stats.ms; // time spent searching, not waiting between slices
      fits.push(fit);
      scope.addGhost(fit.result.final.y, 'candidate');
      scope.draw();
    }
  } catch (err) {
    scope.clearGhosts();
    setBusy(false);
    setState('warn', 'Stopped');
    say(`The search stopped: ${err.message}`, 'bad');
    return;
  }
  ms = Math.round(ms);
  const choice = rankCircuits(fits, span());
  const win = choice.winner;
  if (!reducedMotion.matches) await new Promise((resolve) => setTimeout(resolve, 450));
  const nameOf = (id) => PRESETS.find((p) => p.id === id).name;

  selectPreset(win.id, { keepSketch: true, quiet: true });
  setState('busy', 'Searching');
  const after = await animateSolve(win.problem, win.start, win.result);
  const rest = choice.ranking
    .filter((r) => r !== win)
    .map((r) => `${nameOf(r.id)} ${volts(r.rms)}`)
    .join(', ');
  const why = choice.simplestWins ? ', the simplest circuit within 15 % of the best fit' : '';
  finish(
    `Tried the ${PRESETS.length} built-in circuits in ${ms} ms and picked ${nameOf(win.id)}${why}. RMS error ${volts(win.rms)}. The others: ${rest}.`,
    verdict(win.result, after, { bestRms: choice.ranking[0].rms }),
  );
}

async function snap() {
  if (state.busy) return;
  const prob = problem();
  if (prob.k === 0) {
    say('Every part is fixed, so there is nothing to snap.', 'warn');
    return;
  }
  const before = values();
  let after;
  let message;
  if (prob.M < MIN_SKETCH) {
    after = { ...before };
    for (const pi of prob.free) after[state.params[pi].name] = nearestE12(before[state.params[pi].name]);
    message = 'Rounded each free part to its nearest E12 stock value.';
  } else {
    const result = snapToE12(prob, before);
    after = result.values;
    const rmsBefore = Math.sqrt(result.lossBefore);
    const rmsAfter = Math.sqrt(result.lossAfter);
    message = `Snapped to E12 stock values, the best of ${result.combos} neighbouring combinations. RMS error went from ${volts(rmsBefore)} to ${volts(rmsAfter)}.`;
    if (rmsAfter > 3 * rmsBefore && rmsAfter > 0.02 * span()) {
      message += ' E12 values sit about 20% apart, so the nearest stock parts cannot hold this match. Setting another part to “free” gives the search more room.';
    }
  }
  if (prob.free.every((pi) => after[state.params[pi].name] === before[state.params[pi].name])) {
    say('These values are already on the E12 series.');
    return;
  }
  if (!reducedMotion.matches) {
    setBusy(true);
    scope.setBand(null);
    for (let f = 1; f <= 14; f++) {
      const a = f / 14;
      const v = { ...before };
      for (const pi of prob.free) {
        const n = state.params[pi].name;
        v[n] = before[n] * (after[n] / before[n]) ** a;
      }
      commit(v);
      scope.setTrace(prob.simulateReal(v));
      scope.draw();
      schematic.update(state.params);
      syncRows();
      await frame();
    }
    setBusy(false);
  }
  commit(after);
  refresh();
  setState('ok', 'Snapped to E12');
  say(message, '', 'result');
}

/**
 * One click shows the whole idea: a ringing curve is sketched while the RC filter is
 * selected, the search switches to the circuit that can produce it, and the parts are
 * rounded to stock values.
 */
async function playDemo() {
  if (state.busy) return;
  selectPreset('rc', { quiet: true });
  state.skip = false;
  setBusy(true);
  setState('busy', 'Demo');
  say('Demo, step 1 of 3. A curve that overshoots and rings is sketched. The RC filter selected here can never do that.');

  // the step response of a series RLC (33 Ω, 15 mH, 1 µF), with a little hand wobble
  const alpha = 1100; // decay R/2L, 1/s
  const wd = 8090; // ringing √(1/LC − α²), rad/s
  const curve = (i) => {
    const t = ((i + 1) / STEPS) * state.T;
    const x = i / STEPS;
    return (
      V_STEP * (1 - Math.exp(-alpha * t) * (Math.cos(wd * t) + (alpha / wd) * Math.sin(wd * t))) +
      0.05 * Math.sin(2 * Math.PI * 5.3 * x + 0.4) +
      0.03 * Math.sin(2 * Math.PI * 11.7 * x + 2.1)
    );
  };
  const last = STEPS - 8;
  for (let i = 0; i < last; ) {
    const end = reducedMotion.matches || state.skip ? last : Math.min(last, i + 7);
    for (; i < end; i++) state.target[i] = curve(i);
    scope.draw();
    await frame();
  }
  refresh();
  await pause(700);
  setBusy(false);

  await pickCircuit(); // step 2: try every circuit, switch to the one that fits
  await pause(1500);
  await snap(); // step 3: round to stock values
  say(`${$('status').textContent} That was the whole flow. Clear the sketch and draw your own.`);
}

async function copySpice() {
  const text = toSpice(state.circuit, values(), {
    title: `Kirchhoff^-1 export: ${state.preset.name}`,
    T: state.T,
    steps: STEPS * OVERSAMPLE,
    probe: state.preset.probe,
  });
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    const scratch = document.createElement('textarea');
    scratch.value = text;
    scratch.style.position = 'fixed';
    scratch.style.opacity = '0';
    document.body.append(scratch);
    scratch.select();
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    scratch.remove();
  }
  if (copied) {
    say('SPICE netlist copied. Paste it into LTspice or ngspice to check this design in another simulator.');
  } else {
    say(`This browser blocked copying. Here is the netlist to select by hand:\n\n${text}`, 'pre');
  }
}

function verify() {
  const summary = $('checks-summary');
  summary.textContent = 'Running the checks…';
  setTimeout(() => {
    const t0 = performance.now();
    let checks;
    try {
      checks = runChecks();
    } catch (err) {
      summary.textContent = `The checks could not run: ${err.message}`;
      return;
    }
    const ms = performance.now() - t0;
    const table = document.createElement('table');
    table.className = 'checks';
    for (const c of checks) {
      const tr = table.insertRow();
      const mark = tr.insertCell();
      mark.className = 'mark';
      const badge = document.createElement('span');
      badge.className = `badge ${c.pass ? '' : 'fail'}`.trim();
      badge.textContent = c.pass ? 'pass' : 'fail';
      mark.append(badge);
      const what = tr.insertCell();
      const strong = document.createElement('strong');
      strong.textContent = c.name;
      const detail = document.createElement('span');
      detail.className = 'what';
      detail.textContent = ` ${c.what}`;
      what.append(strong, detail);
      const num = tr.insertCell();
      num.className = 'num';
      num.textContent = `${c.shown} (limit ${c.bound})`;
    }
    $('checks').replaceChildren(table);
    const passed = checks.filter((c) => c.pass).length;
    // the small light in the top bar: the page tested itself when it opened
    const health = $('health');
    health.dataset.kind = passed === checks.length ? 'ok' : 'warn';
    health.lastElementChild.textContent = `${passed} of ${checks.length} checks pass`;
    summary.textContent = `${passed} of ${checks.length} checks pass. They compare the simulator with textbook closed-form answers and finite differences, and ran in your browser just now in ${Math.round(ms)} ms.`;
  }, 80);
}

// ---------- wiring ----------

/** Whatever goes wrong inside an action, the page must come back to a usable state. */
const guarded = (action) => async () => {
  try {
    await action();
  } catch (err) {
    console.error(err);
    state.skip = false;
    scope.clearGhosts();
    setBusy(false);
    refresh();
    setState('warn', 'Stopped');
    say(`That did not finish: ${err.message}. Nothing was lost, so you can try again.`, 'bad');
  }
};

buildCircuitNav();
$('netlist').value = DEFAULT_NETLIST;
$('solve').addEventListener('click', guarded(findParts));
$('auto').addEventListener('click', guarded(pickCircuit));
$('snap').addEventListener('click', guarded(snap));
$('spice').addEventListener('click', guarded(copySpice));
$('demo').addEventListener('click', guarded(playDemo));
$('example').addEventListener('click', loadExample);
$('clear').addEventListener('click', clearSketch);
$('recheck').addEventListener('click', verify);
$('apply-netlist').addEventListener('click', () => {
  if (selectPreset('custom', { keepSketch: true, quiet: true })) {
    say(`Netlist in use: ${state.circuit.elements.length} parts, ${state.params.filter((p) => !p.locked).length} of them free. Draw the output you want, or load the example sketch.`);
  }
});
$('netlist').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('apply-netlist').click();
});
$('tol').addEventListener('change', (e) => {
  state.tolerance = e.target.checked;
  refresh();
});
$('span').addEventListener('change', (e) => {
  state.T = Number(e.target.value);
  scope.configure({ T: state.T });
  syncReadouts();
  afterEdit();
});
$('method').addEventListener('change', (e) => {
  state.optimizer = e.target.value;
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.busy) state.skip = true;
});
window.addEventListener('resize', () => {
  if (!state.preset) return;
  drawLoss();
  drawBode();
  const r = problem();
  drawSens(r, r.evaluate(r.uFromValues(values())));
});

const wanted = new URLSearchParams(location.search).get('circuit');
if (!selectPreset(wanted ?? PRESETS[0].id)) selectPreset(PRESETS[0].id);
document.fonts?.ready.then(() => {
  scope.draw();
  refresh();
  drawLoss();
});
verify();

// On GitHub Pages, link back to the repository.
const host = location.hostname.match(/^([^.]+)\.github\.io$/);
const repo = location.pathname.split('/').filter(Boolean)[0];
if (host && repo) {
  $('source').href = `https://github.com/${host[1]}/${repo}`;
  $('source').hidden = false;
}
