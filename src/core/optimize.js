/**
 * Inverse design: find component values whose simulated output matches a target waveform.
 *
 * Parameters are optimised as u = ln(value). That keeps every value positive and makes
 * a step mean "multiply by a factor", which suits components that span many decades.
 *
 * Pipeline
 *   1. scan     a low-discrepancy sweep of the search box with the plain-float simulator
 *   2. refine   Levenberg–Marquardt from the best few starts, using the exact Jacobian
 *               that the dual-number simulator returns in a single pass
 *   3. snap     search the neighbouring E12 values for the best buildable combination
 *
 * Two more tools reuse the same machinery:
 *   chooseCircuit   run the pipeline on several topologies and keep the simplest good fit
 *   toleranceBand   turn the exact sensitivities into a worst-case band for real parts
 */

import { Real, dualAlgebra } from './algebra.js';
import { simulate } from './transient.js';
import { luFactor, luSolve, symEig } from './linalg.js';
import { e12Bracket } from './units.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * @param spec.circuit  netlist
 * @param spec.probe    [nodeA, nodeB]
 * @param spec.T, spec.steps  time span and number of samples
 * @param spec.params   [{ name, value, min, max, locked }]
 * @param spec.target   Float64Array(steps); NaN where nothing was drawn
 */
export function makeProblem({ circuit, probe, T, steps, params, target, method = 'trap', oversample = 2 }) {
  const free = params.map((_, i) => i).filter((i) => !params[i].locked);
  const k = free.length;
  const alg = dualAlgebra(k);
  const mask = [];
  for (let i = 0; i < steps; i++) if (Number.isFinite(target[i])) mask.push(i);
  const M = mask.length;
  const lo = Float64Array.from(free, (i) => Math.log(params[i].min));
  const hi = Float64Array.from(free, (i) => Math.log(params[i].max));
  const counters = { real: 0, dual: 0 };

  const clamp = (u) => Float64Array.from(u, (x, j) => Math.min(hi[j], Math.max(lo[j], x)));

  const valuesFromU = (u) => {
    const v = Object.fromEntries(params.map((p) => [p.name, p.value]));
    free.forEach((pi, j) => {
      v[params[pi].name] = Math.exp(u[j]);
    });
    return v;
  };
  const uFromValues = (values) => clamp(free.map((pi) => Math.log(values[params[pi].name])));

  /** Fast forward simulation on plain floats. */
  const simulateReal = (values, os = oversample) => {
    counters.real++;
    return Float64Array.from(simulate(Real, circuit, values, { T, steps, probe, method, oversample: os }).y);
  };

  /** Mean squared error over the drawn samples, in V². */
  const lossOf = (y) => {
    let s = 0;
    for (const i of mask) {
      const r = y[i] - target[i];
      s += r * r;
    }
    return M ? s / M : 0;
  };

  /**
   * One dual-number simulation: output, loss, exact gradient g = ∂loss/∂u and the
   * Gauss–Newton matrix H = (2/M)·JᵀJ, where J[i][j] = ∂y(t_i)/∂u_j.
   */
  const evaluate = (uIn) => {
    counters.dual++;
    const u = clamp(uIn);
    const values = {};
    for (const p of params) values[p.name] = alg.from(p.value);
    free.forEach((pi, j) => {
      const x = Math.exp(u[j]);
      values[params[pi].name] = alg.variable(x, j, x); // d(value)/du = value
    });
    const { y: out } = simulate(alg, circuit, values, { T, steps, probe, method, oversample });
    const y = new Float64Array(steps);
    const sens = Array.from({ length: k }, () => new Float64Array(steps));
    for (let i = 0; i < steps; i++) {
      y[i] = out[i].v;
      for (let j = 0; j < k; j++) sens[j][i] = out[i].d[j];
    }
    const g = new Float64Array(k);
    const H = Array.from({ length: k }, () => new Float64Array(k));
    let s = 0;
    for (const i of mask) {
      const r = y[i] - target[i];
      s += r * r;
      for (let j = 0; j < k; j++) {
        g[j] += r * sens[j][i];
        for (let l = 0; l <= j; l++) H[j][l] += sens[j][i] * sens[l][i];
      }
    }
    const c = M ? 2 / M : 0;
    for (let j = 0; j < k; j++) {
      g[j] *= c;
      for (let l = 0; l <= j; l++) {
        H[j][l] *= c;
        H[l][j] = H[j][l];
      }
    }
    return { u, loss: M ? s / M : 0, y, sens, g, H };
  };

  return {
    circuit, params, free, k, M, lo, hi, target, steps, T, counters,
    clamp, valuesFromU, uFromValues, simulateReal, lossOf, evaluate,
  };
}

/**
 * Levenberg–Marquardt: solve (H + λ·diag(H))·δ = −g, accept the step only if the error
 * drops, and adapt λ. Small λ behaves like Gauss–Newton (fast near the answer), large λ
 * like cautious gradient descent (safe far away).
 */
export function levenbergMarquardt(problem, u0, { maxIter = 60, lambda0 = 1e-3, maxStep = 2.5 } = {}) {
  const { k } = problem;
  let cur = problem.evaluate(u0);
  let lambda = lambda0;
  let stalled = 0;
  const history = [{ u: cur.u, loss: cur.loss }];
  for (let iter = 0; iter < maxIter && k > 0; iter++) {
    const maxDiag = Math.max(...cur.H.map((row, i) => row[i]), 1e-300);
    let accepted = null;
    for (let tries = 0; tries < 14 && lambda < 1e14; tries++) {
      const A = cur.H.map((row, i) =>
        Array.from(row, (v, j) => (i === j ? v + lambda * (v + 1e-9 * maxDiag) : v)),
      );
      let delta;
      try {
        delta = luSolve(Real, luFactor(Real, A), Array.from(cur.g, (v) => -v));
      } catch {
        lambda *= 10;
        continue;
      }
      const next = cur.u.map((x, j) => x + Math.max(-maxStep, Math.min(maxStep, delta[j])));
      const trial = problem.evaluate(next);
      if (trial.loss < cur.loss) {
        accepted = trial;
        lambda = Math.max(lambda / 4, 1e-10);
        break;
      }
      lambda *= 5;
    }
    if (!accepted) break;
    const gain = (cur.loss - accepted.loss) / cur.loss;
    cur = accepted;
    history.push({ u: cur.u, loss: cur.loss });
    if (gain < 1e-10 || cur.loss < 1e-24) break;
    // a sketch this circuit cannot follow: stop once progress has all but ended
    stalled = gain < 1e-6 ? stalled + 1 : 0;
    if (stalled >= 4) break;
  }
  return { final: cur, history };
}

/** Adam (Kingma & Ba, 2015) with exponential learning-rate decay. Kept for comparison with LM. */
export function adam(problem, u0, { iters = 250, lr = 0.12, beta1 = 0.9, beta2 = 0.999, eps = 1e-8 } = {}) {
  const { k } = problem;
  let cur = problem.evaluate(u0);
  let best = cur;
  const m = new Float64Array(k);
  const v = new Float64Array(k);
  const history = [{ u: cur.u, loss: cur.loss }];
  for (let t = 1; t <= iters && k > 0; t++) {
    const rate = lr * 0.02 ** (t / iters);
    const next = new Float64Array(k);
    for (let j = 0; j < k; j++) {
      m[j] = beta1 * m[j] + (1 - beta1) * cur.g[j];
      v[j] = beta2 * v[j] + (1 - beta2) * cur.g[j] * cur.g[j];
      const mHat = m[j] / (1 - beta1 ** t);
      const vHat = v[j] / (1 - beta2 ** t);
      next[j] = cur.u[j] - (rate * mHat) / (Math.sqrt(vHat) + eps);
    }
    cur = problem.evaluate(next);
    history.push({ u: cur.u, loss: cur.loss });
    if (cur.loss < best.loss) best = cur;
  }
  return { final: best, history };
}

/** Halton low-discrepancy sequence: covers the search box more evenly than random points. */
function halton(index, base) {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}
const PRIMES = [2, 3, 5, 7, 11, 13];

/** Simulations `from`..`to` of the low-discrepancy sweep, in the order they were tried. */
function scanRange(problem, from, to) {
  const { k, lo, hi } = problem;
  const out = [];
  for (let s = from; s <= to && k > 0; s++) {
    const u = Float64Array.from({ length: k }, (_, j) => lo[j] + (hi[j] - lo[j]) * halton(s, PRIMES[j % PRIMES.length]));
    const y = problem.simulateReal(problem.valuesFromU(u), 1);
    out.push({ u, loss: problem.lossOf(y), y, order: s });
  }
  return out;
}

/** Coarse global sweep with the plain-float simulator. Returns candidates sorted by error. */
export function scan(problem, { samples = 300 } = {}) {
  return scanRange(problem, 1, samples).sort((a, b) => a.loss - b.loss);
}

const SCAN_SLICE = 40; // simulations per slice of the sweep

/**
 * The full search as a sequence of short slices: the sweep in batches, then one
 * refinement run per starting point (the best of the sweep, and the user's current
 * values). Every `yield` is a place where the caller may pause. `solve` runs the slices
 * back to back; `solveAsync` hands control back between them, so a page stays
 * responsive while it searches. Both return exactly the same answer.
 */
function* solveSlices(problem, startValues, { optimizer = 'lm', samples = 300, starts = 3, maxIter = 60 } = {}) {
  const before = { ...problem.counters };
  let ms = 0; // time spent computing, not waiting between slices
  let t = now();
  const lap = () => {
    ms += now() - t;
  };

  const scanned = [];
  for (let from = 1; from <= samples; from += SCAN_SLICE) {
    scanned.push(...scanRange(problem, from, Math.min(samples, from + SCAN_SLICE - 1)));
    lap();
    yield;
    t = now();
  }
  scanned.sort((a, b) => a.loss - b.loss);

  const seeds = [...scanned.slice(0, starts).map((s) => s.u), problem.uFromValues(startValues)];
  const runs = [];
  for (const u of optimizer === 'adam' ? seeds.slice(0, 1) : seeds) {
    runs.push(optimizer === 'adam' ? adam(problem, u) : levenbergMarquardt(problem, u, { maxIter }));
    lap();
    yield;
    t = now();
  }
  runs.sort((a, b) => a.final.loss - b.final.loss);
  const best = runs[0];
  lap();
  return {
    values: problem.valuesFromU(best.final.u),
    final: best.final,
    history: best.history,
    scanned,
    stats: {
      ms,
      optimizer,
      iterations: best.history.length - 1,
      starts: runs.length,
      realSims: problem.counters.real - before.real,
      dualSims: problem.counters.dual - before.dual,
    },
  };
}

/** Full solve: sweep, then refine the best starts (and the user's current values). */
export function solve(problem, startValues, options) {
  const slices = solveSlices(problem, startValues, options);
  let step = slices.next();
  while (!step.done) step = slices.next();
  return step.value;
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve));

/** The same solve, pausing between slices. `pause` returns a promise; by default it waits for the next task. */
export async function solveAsync(problem, startValues, options, pause = nextTask) {
  const slices = solveSlices(problem, startValues, options);
  let step = slices.next();
  while (!step.done) {
    await pause();
    step = slices.next();
  }
  return step.value;
}

/**
 * Replace every free value by a purchasable E12 value. Rounding each part on its own
 * can push errors the same way, so all combinations of the two nearest E12 values
 * are simulated and the best one wins.
 */
export function snapToE12(problem, values) {
  const { params, free } = problem;
  const lossBefore = problem.lossOf(problem.simulateReal(values));
  const options = free.map((pi) => {
    const p = params[pi];
    const inRange = e12Bracket(values[p.name]).filter((v) => v >= p.min * 0.999 && v <= p.max * 1.001);
    return inRange.length ? inRange : [values[p.name]];
  });
  let best = null;
  let combos = 0;
  const walk = (j, picked) => {
    if (j === free.length) {
      const trial = { ...values };
      free.forEach((pi, idx) => {
        trial[params[pi].name] = picked[idx];
      });
      const loss = problem.lossOf(problem.simulateReal(trial));
      combos++;
      if (!best || loss < best.loss) best = { values: trial, loss };
      return;
    }
    for (const v of options[j]) walk(j + 1, [...picked, v]);
  };
  walk(0, []);
  return { values: best.values, lossBefore, lossAfter: best.loss, combos };
}

/**
 * Can the target pin down every free component?
 * Eigenvalues of the scaled JᵀJ: a (near-)zero eigenvalue is a direction in ln-value
 * space along which the output does not change, for example R·C in an RC filter.
 */
export function identifiability(problem, evaluation) {
  const { k, free, params } = problem;
  if (k < 2) return { determined: true, ratio: 1, flat: [] };
  const d = evaluation.H.map((row, i) => Math.sqrt(Math.max(row[i], 1e-300)));
  const S = evaluation.H.map((row, i) => Array.from(row, (v, j) => v / (d[i] * d[j])));
  const { values, vectors } = symEig(S);
  let iMin = 0;
  let max = -Infinity;
  values.forEach((v, i) => {
    if (v < values[iMin]) iMin = i;
    if (v > max) max = v;
  });
  const ratio = Math.max(values[iMin], 0) / max;
  const flat = vectors[iMin]
    .map((w, j) => ({ name: params[free[j]].name, weight: w }))
    .filter((e) => Math.abs(e.weight) > 0.25);
  return { determined: ratio > 1e-7, ratio, flat };
}

/**
 * Topology selection: fit every candidate circuit to the same target, then prefer the
 * circuit with the fewest parts among those that fit about as well as the best one
 * (within 15 % plus a small absolute margin). Simpler circuits win ties on purpose.
 *
 * @param candidates [{ id, circuit, probe, params }]
 * @param shared     { T, steps, target, span }  span = visible voltage range, for the margin
 */
export function chooseCircuit(candidates, { span = 12, ...shared }) {
  return rankCircuits(candidates.map((c) => fitCircuit(c, shared)), span);
}

/** Fit one candidate circuit. A lighter search than `solve` defaults, since most candidates lose. */
const FIT_OPTIONS = { samples: 200, starts: 2, maxIter: 30 }; // a lighter search, run once per circuit

function fitSetup(candidate, { T, steps, target, oversample = 2 }) {
  const { id, circuit, probe, params } = candidate;
  const problem = makeProblem({ circuit, probe, T, steps, params, target, oversample });
  const start = Object.fromEntries(params.map((p) => [p.name, p.value]));
  const wrap = (result) => ({ id, rms: Math.sqrt(result.final.loss), parts: params.length, problem, start, result });
  return { problem, start, wrap };
}

export function fitCircuit(candidate, shared) {
  const { problem, start, wrap } = fitSetup(candidate, shared);
  return wrap(solve(problem, start, FIT_OPTIONS));
}

/** The same fit, pausing between slices of the search. */
export async function fitCircuitAsync(candidate, shared, pause) {
  const { problem, start, wrap } = fitSetup(candidate, shared);
  return wrap(await solveAsync(problem, start, FIT_OPTIONS, pause));
}

/** Occam's razor over fitted candidates: the fewest parts among the near-best fits. */
export function rankCircuits(fits, span = 12) {
  const ranking = [...fits].sort((a, b) => a.rms - b.rms);
  const limit = ranking[0].rms * 1.15 + 0.003 * span;
  const winner = fits.filter((r) => r.rms <= limit).sort((a, b) => a.parts - b.parts || a.rms - b.rms)[0];
  return { winner, ranking, simplestWins: winner !== ranking[0] };
}

/**
 * Worst-case effect of part tolerances, to first order.
 * One dual-number run gives S_j(t) = dv/d(ln value_j) for every part. If each part may be
 * off by a factor (1 ± tolerance), the output can move by at most sum_j |S_j(t)|·ln(1 + tolerance).
 *
 * @returns {{mid: Float64Array, half: Float64Array, worst: number}} centre, half-width, largest half-width
 */
export function toleranceBand({ circuit, probe, T, steps, values, tolerance = 0.05, method = 'trap', oversample = 2 }) {
  const names = [...new Set(circuit.elements.filter((e) => e.type !== 'V').map((e) => e.param))];
  const alg = dualAlgebra(names.length);
  const duals = {};
  names.forEach((n, j) => {
    duals[n] = alg.variable(values[n], j, values[n]);
  });
  const { y } = simulate(alg, circuit, duals, { T, steps, probe, method, oversample });
  const mid = new Float64Array(steps);
  const half = new Float64Array(steps);
  const reach = Math.log(1 + tolerance);
  let worst = 0;
  for (let i = 0; i < steps; i++) {
    mid[i] = y[i].v;
    let sum = 0;
    for (let j = 0; j < names.length; j++) sum += Math.abs(y[i].d[j]);
    half[i] = sum * reach;
    if (half[i] > worst) worst = half[i];
  }
  return { mid, half, worst };
}
