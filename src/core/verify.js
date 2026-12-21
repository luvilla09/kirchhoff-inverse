/**
 * Numerical checks against ground truth.
 * The same function runs in `node --test` and in the browser ("Numerical checks" panel),
 * so what the page claims is exactly what the test suite asserts.
 */

import { Real } from './algebra.js';
import { Circuit, step, pulse } from './circuit.js';
import { simulate } from './transient.js';
import { luFactor, luSolve } from './linalg.js';
import { makeProblem, solve, levenbergMarquardt } from './optimize.js';
import { frequencyResponse } from './ac.js';

const V0 = 5;

function rc(source = step(V0)) {
  return new Circuit().V('Vs', 'in', 'gnd', source).R('R', 'in', 'out').C('C', 'out', 'gnd');
}
function rlc() {
  return new Circuit().V('Vs', 'in', 'gnd', step(V0)).R('R', 'in', 'a').L('L', 'a', 'out').C('C', 'out', 'gnd');
}
function ladder() {
  return new Circuit()
    .V('Vs', 'in', 'gnd', step(V0))
    .R('R1', 'in', 'a')
    .C('C1', 'a', 'gnd')
    .R('R2', 'a', 'out')
    .C('C2', 'out', 'gnd');
}

const run = (circuit, values, opts) =>
  Float64Array.from(simulate(Real, circuit, values, { probe: ['out', 'gnd'], ...opts }).y);

function maxError(y, exact, T) {
  const h = T / y.length;
  let e = 0;
  for (let i = 0; i < y.length; i++) e = Math.max(e, Math.abs(y[i] - exact((i + 1) * h)));
  return e;
}

/** Underdamped series RLC, voltage across C, for a step of height V0. */
function rlcExact({ R, L, C }) {
  const alpha = R / (2 * L);
  const wd = Math.sqrt(1 / (L * C) - alpha * alpha);
  return (t) => V0 * (1 - Math.exp(-alpha * t) * (Math.cos(wd * t) + (alpha / wd) * Math.sin(wd * t)));
}

export function runChecks() {
  const checks = [];
  const add = (name, what, value, limit, format = (x) => x.toExponential(1)) =>
    checks.push({ name, what, value, limit, pass: Number.isFinite(value) && value <= limit, shown: format(value), bound: format(limit) });
  const volts = (x) => `${(x * 1e3).toPrecision(2)} mV`;
  const plain = (x) => x.toPrecision(2);

  // 1. RC step response against V(1 − e^(−t/RC))
  {
    const v = { R: 4.7e3, C: 100e-9 };
    const T = 5e-3;
    const tau = v.R * v.C;
    const y = run(rc(), v, { T, steps: 600, oversample: 2 });
    add('RC step response', 'max error against V(1 − e^(−t/RC)), 5 V step', maxError(y, (t) => V0 * (1 - Math.exp(-t / tau)), T), 1e-4, volts);
  }

  // 2. Underdamped RLC against the closed-form solution
  const rlcValues = { R: 47, L: 22e-3, C: 1e-6 };
  {
    const T = 10e-3;
    const y = run(rlc(), rlcValues, { T, steps: 600, oversample: 2 });
    add('RLC ringing', 'max error against the closed-form underdamped response', maxError(y, rlcExact(rlcValues), T), 5e-3, volts);
  }

  // 3. Two-stage RC ladder against its two-pole solution
  {
    const v = { R1: 2.2e3, C1: 100e-9, R2: 10e3, C2: 47e-9 };
    const T = 5e-3;
    const a = v.R1 * v.C1 * v.R2 * v.C2;
    const b = v.R1 * v.C1 + v.R1 * v.C2 + v.R2 * v.C2;
    const disc = Math.sqrt(b * b - 4 * a);
    const p1 = (-b + disc) / (2 * a);
    const p2 = (-b - disc) / (2 * a);
    const exact = (t) => V0 * (1 + (p2 * Math.exp(p1 * t) - p1 * Math.exp(p2 * t)) / (p1 - p2));
    const y = run(ladder(), v, { T, steps: 600, oversample: 2 });
    add('RC ladder', 'max error against the two-pole closed form', maxError(y, exact, T), 1e-4, volts);
  }

  // 4. Source jump in the middle of the run (charge, then discharge)
  {
    const v = { R: 4.7e3, C: 100e-9 };
    const T = 6e-3;
    const tOff = 3e-3;
    const tau = v.R * v.C;
    const vOff = V0 * (1 - Math.exp(-tOff / tau));
    const exact = (t) => (t <= tOff ? V0 * (1 - Math.exp(-t / tau)) : vOff * Math.exp(-(t - tOff) / tau));
    const y = run(rc(pulse(V0, 0, tOff)), v, { T, steps: 600, oversample: 2 });
    add('Source breakpoint', 'RC charged then discharged by a pulse, max error', maxError(y, exact, T), 1e-4, volts);
  }

  // 5. Order of accuracy: halve the step, measure how the error shrinks
  {
    const T = 10e-3;
    const exact = rlcExact(rlcValues);
    const order = (method) => {
      const e1 = maxError(run(rlc(), rlcValues, { T, steps: 2000, method }), exact, T);
      const e2 = maxError(run(rlc(), rlcValues, { T, steps: 4000, method }), exact, T);
      return Math.log2(e1 / e2);
    };
    add('Backward Euler order', 'observed order of accuracy, expected 1', Math.abs(order('be') - 1), 0.15, plain);
    add('Trapezoidal order', 'observed order of accuracy, expected 2', Math.abs(order('trap') - 2), 0.15, plain);
  }

  // 6–7. Dual-number derivatives
  const rlcSpec = (target, start = { R: 220, L: 10e-3 }) => ({
    circuit: rlc(),
    probe: ['out', 'gnd'],
    T: 10e-3,
    steps: 600,
    target,
    params: [
      { name: 'R', value: start.R, min: 1, max: 1e5, locked: false },
      { name: 'L', value: start.L, min: 1e-4, max: 1, locked: false },
      { name: 'C', value: 1e-6, min: 1e-9, max: 1e-4, locked: true },
    ],
  });
  const hidden = { R: 33, L: 27e-3, C: 1e-6 };
  const target = run(rlc(), hidden, { T: 10e-3, steps: 600, oversample: 2 });
  {
    const problem = makeProblem(rlcSpec(target));
    const u = problem.uFromValues({ R: 220, L: 10e-3, C: 1e-6 });
    const ad = problem.evaluate(u).g;
    let worst = 0;
    for (let j = 0; j < problem.k; j++) {
      const d = 1e-5;
      const up = Float64Array.from(u);
      const dn = Float64Array.from(u);
      up[j] += d;
      dn[j] -= d;
      const fd = (problem.lossOf(problem.simulateReal(problem.valuesFromU(up))) - problem.lossOf(problem.simulateReal(problem.valuesFromU(dn)))) / (2 * d);
      worst = Math.max(worst, Math.abs(ad[j] - fd) / Math.abs(fd));
    }
    add('Gradient check', 'dual-number gradient against central finite differences, relative', worst, 1e-6);
  }
  {
    // ∂v/∂ln R of an RC filter is −V·(t/τ)·e^(−t/τ)
    const tau = 4.7e3 * 100e-9;
    const T = 5e-3;
    const problem = makeProblem({
      circuit: rc(),
      probe: ['out', 'gnd'],
      T,
      steps: 600,
      target: new Float64Array(600),
      params: [
        { name: 'R', value: 4.7e3, min: 10, max: 1e6, locked: false },
        { name: 'C', value: 100e-9, min: 1e-9, max: 1e-4, locked: true },
      ],
    });
    const { sens } = problem.evaluate(problem.uFromValues({ R: 4.7e3, C: 100e-9 }));
    add('Sensitivity', '∂v/∂ln R from dual numbers against −V(t/τ)e^(−t/τ)', maxError(sens[0], (t) => -V0 * (t / tau) * Math.exp(-t / tau), T), 1e-4, volts);
  }

  // 8. Parameter recovery: hide a circuit, give only its waveform, find it again
  {
    const problem = makeProblem(rlcSpec(target));
    const result = solve(problem, { R: 220, L: 10e-3, C: 1e-6 });
    const err = Math.max(Math.abs(result.values.R / hidden.R - 1), Math.abs(result.values.L / hidden.L - 1));
    add('Parameter recovery', 'hidden R and L recovered from the waveform alone, relative error', err, 1e-6);
  }

  // 9. Levenberg–Marquardt from one poor start still reduces the error monotonically
  {
    const problem = makeProblem(rlcSpec(target));
    const { history } = levenbergMarquardt(problem, problem.uFromValues({ R: 60, L: 20e-3, C: 1e-6 }));
    let worst = 0;
    for (let i = 1; i < history.length; i++) worst = Math.max(worst, history[i].loss / history[i - 1].loss);
    add('Monotone descent', 'largest error ratio between consecutive accepted steps (must stay below 1)', worst, 1, plain);
  }

  // 10. Frequency response on complex numbers: RC gain at cutoff is 1/√2, RLC gain at resonance is Q
  {
    const v = { R: 4.7e3, C: 100e-9 };
    const fc = 1 / (2 * Math.PI * v.R * v.C);
    const rcGain = frequencyResponse(rc(), v, ['out', 'gnd'], [fc])[0].mag;
    const f0 = 1 / (2 * Math.PI * Math.sqrt(rlcValues.L * rlcValues.C));
    const q = Math.sqrt(rlcValues.L / rlcValues.C) / rlcValues.R;
    const rlcGain = frequencyResponse(rlc(), rlcValues, ['out', 'gnd'], [f0])[0].mag;
    add('Frequency response', 'gain at RC cutoff against 1/√2 and at RLC resonance against Q, relative', Math.max(Math.abs(rcGain * Math.SQRT2 - 1), Math.abs(rlcGain / q - 1)), 1e-12);
  }

  // 11. Linear solver residual
  {
    const n = 6;
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
    const A = Array.from({ length: n }, () => Array.from({ length: n }, rnd));
    const b = Array.from({ length: n }, rnd);
    const x = luSolve(Real, luFactor(Real, A), b);
    let res = 0;
    for (let i = 0; i < n; i++) res = Math.max(res, Math.abs(A[i].reduce((s, a, j) => s + a * x[j], 0) - b[i]));
    add('LU solve', 'residual ‖A·x − b‖∞ on a 6×6 system', res, 1e-12);
  }

  return checks;
}
