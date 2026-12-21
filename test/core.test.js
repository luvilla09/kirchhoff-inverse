import test from 'node:test';
import assert from 'node:assert/strict';

import { Real, Complex, dualAlgebra } from '../src/core/algebra.js';
import { frequencyResponse, logSpace } from '../src/core/ac.js';
import { luFactor, luSolve, symEig, SingularMatrixError } from '../src/core/linalg.js';
import { Circuit, step } from '../src/core/circuit.js';
import { assemble, simulate } from '../src/core/transient.js';
import { formatEng, parseEng, e12Bracket, nearestE12, isE12 } from '../src/core/units.js';
import { makeProblem, solve, solveAsync, snapToE12, identifiability, adam, chooseCircuit, fitCircuit, fitCircuitAsync, toleranceBand } from '../src/core/optimize.js';
import { parseNetlist, toSpice, NetlistError } from '../src/core/netlist.js';
import { PRESETS, STEPS, OVERSAMPLE } from '../src/presets.js';
import { runChecks } from '../src/core/verify.js';
import { restingVoltage, restIsFixed, gapReport } from '../src/core/diagnose.js';

// ---- ground-truth checks (shared with the browser panel) ----
for (const check of runChecks()) {
  test(`${check.name}: ${check.what}`, () => {
    assert.ok(check.pass, `measured ${check.shown}, limit ${check.bound}`);
  });
}

// ---- dual numbers ----
test('dual numbers obey the product and quotient rules', () => {
  const D = dualAlgebra(2);
  const x = D.variable(3, 0);
  const y = D.variable(-2, 1);
  // f = (x·y + x) / (y − x·x)
  const f = D.div(D.add(D.mul(x, y), x), D.sub(y, D.mul(x, x)));
  const num = 3 * -2 + 3;
  const den = -2 - 9;
  assert.equal(f.v, num / den);
  const dfdx = ((-2 + 1) * den - num * (-2 * 3)) / (den * den);
  const dfdy = (3 * den - num * 1) / (den * den);
  assert.ok(Math.abs(f.d[0] - dfdx) < 1e-14);
  assert.ok(Math.abs(f.d[1] - dfdy) < 1e-14);
});

test('LU on dual numbers differentiates the solution of a linear system', () => {
  // x = A(p)⁻¹ b with A = [[p, 1], [2, 3]], b = [1, 1]  =>  x0 = 2/(3p − 2)
  const D = dualAlgebra(1);
  const p = D.variable(4, 0);
  const A = [[p, D.from(1)], [D.from(2), D.from(3)]];
  const x = luSolve(D, luFactor(D, A), [D.from(1), D.from(1)]);
  assert.ok(Math.abs(x[0].v - 2 / 10) < 1e-15);
  assert.ok(Math.abs(x[0].d[0] - -6 / 100) < 1e-15);
});

// ---- linear algebra ----
test('singular matrices are reported, not silently solved', () => {
  assert.throws(() => luFactor(Real, [[1, 2], [2, 4]]), SingularMatrixError);
});

test('Jacobi eigen-decomposition reconstructs the matrix', () => {
  const S = [[4, 1, 0.5], [1, 3, 0.2], [0.5, 0.2, 1]];
  const { values, vectors } = symEig(S);
  for (let i = 0; i < 3; i++) {
    for (let r = 0; r < 3; r++) {
      const Sv = S[r].reduce((s, a, c) => s + a * vectors[i][c], 0);
      assert.ok(Math.abs(Sv - values[i] * vectors[i][r]) < 1e-10);
    }
  }
});

// ---- MNA ----
test('a resistor divider settles at the divider ratio', () => {
  const c = new Circuit().V('Vs', 'in', 'gnd', step(10)).R('R1', 'in', 'out').R('R2', 'out', 'gnd');
  const { y } = simulate(Real, c, { R1: 3e3, R2: 1e3 }, { T: 1e-3, steps: 10, probe: ['out', 'gnd'] });
  assert.ok(Math.abs(y[9] - 2.5) < 1e-12);
});

test('MNA stamps: a resistor touches four entries, a grounded capacitor one', () => {
  const c = new Circuit().V('Vs', 'in', 'gnd', step(1)).R('R', 'in', 'out').C('C', 'out', 'gnd');
  const touched = {};
  const { A, size } = assemble(Real, c, { R: 1e3, C: 1e-6 }, 1e-5, 'trap', (el, r, col) => {
    (touched[el.name] ??= []).push(`${r},${col}`);
  });
  assert.equal(size, 3);
  assert.equal(touched.R.length, 4);
  assert.deepEqual(touched.C, ['1,1']);
  assert.ok(Math.abs(A[1][1] - (1e-3 + (2 * 1e-6) / 1e-5)) < 1e-15);
  assert.equal(A[0][2], 1);
  assert.deepEqual(c.unknowns(), ['v(in)', 'v(out)', 'i(Vs)']);
});

test('an inductor is a short circuit at DC, a capacitor is open', () => {
  const c = new Circuit().V('Vs', 'in', 'gnd', step(5)).L('L', 'in', 'out').R('R', 'out', 'gnd').C('C', 'out', 'gnd');
  const { y } = simulate(Real, c, { L: 1e-3, R: 100, C: 1e-7 }, { T: 5e-3, steps: 500, probe: ['out', 'gnd'] });
  assert.ok(Math.abs(y[499] - 5) < 1e-6);
});

// ---- units ----
test('engineering notation', () => {
  assert.equal(formatEng(4700, 'Ω'), '4.70 kΩ');
  assert.equal(formatEng(4700, 'Ω', { trim: true }), '4.7 kΩ');
  assert.equal(formatEng(100e-9, 'F'), '100 nF');
  assert.equal(formatEng(999.96, 'Ω'), '1.00 kΩ');
  assert.equal(formatEng(0.022, 'H', { trim: true }), '22 mH');
  assert.equal(formatEng(1e-6, 'F', { trim: true }), '1 µF');
  assert.equal(formatEng(-0.0375, 'V'), '−37.5 mV');
});

test('parsing engineering notation', () => {
  const close = (a, b) => assert.ok(Math.abs(a / b - 1) < 1e-12, `${a} vs ${b}`);
  close(parseEng('4.7k'), 4700);
  close(parseEng('100 nF'), 100e-9);
  close(parseEng('22mH'), 0.022);
  close(parseEng('1u'), 1e-6);
  close(parseEng('2.2 µF'), 2.2e-6);
  close(parseEng('1e3'), 1000);
  close(parseEng('0,47 µ'), 0.47e-6);
  close(parseEng('330 Ω'), 330);
  assert.ok(Number.isNaN(parseEng('abc')));
  assert.ok(Number.isNaN(parseEng('')));
});

test('E12 series', () => {
  assert.deepEqual(e12Bracket(5000), [4700, 5600]);
  assert.deepEqual(e12Bracket(4700), [4700]);
  assert.deepEqual(e12Bracket(9.5e-8), [8.2e-8, 1e-7]);
  assert.equal(nearestE12(5000), 4700);
  assert.equal(nearestE12(5200), 5600);
  assert.ok(isE12(2.2e-5));
  assert.ok(!isE12(2.3e-5));
});

// ---- inverse design ----
const rlcNet = () => new Circuit().V('Vs', 'in', 'gnd', step(5)).R('R', 'in', 'a').L('L', 'a', 'out').C('C', 'out', 'gnd');
const rlcProblem = (target, locks = { C: true }) =>
  makeProblem({
    circuit: rlcNet(),
    probe: ['out', 'gnd'],
    T: 10e-3,
    steps: 600,
    target,
    params: [
      { name: 'R', value: 220, min: 1, max: 1e5, locked: !!locks.R },
      { name: 'L', value: 10e-3, min: 1e-4, max: 1, locked: !!locks.L },
      { name: 'C', value: 1e-6, min: 1e-9, max: 1e-4, locked: !!locks.C },
    ],
  });
const rlcTarget = () =>
  Float64Array.from(simulate(Real, rlcNet(), { R: 36, L: 30e-3, C: 1e-6 }, { T: 10e-3, steps: 600, probe: ['out', 'gnd'], oversample: 2 }).y);

test('a partly drawn, noisy target is still fitted closely', () => {
  const target = rlcTarget();
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.1;
  for (let i = 0; i < target.length; i++) target[i] = i > 450 ? NaN : target[i] + noise();
  const result = solve(rlcProblem(target), { R: 220, L: 10e-3, C: 1e-6 });
  assert.ok(Math.abs(result.values.R / 36 - 1) < 0.03, `R = ${result.values.R}`);
  assert.ok(Math.abs(result.values.L / 30e-3 - 1) < 0.01, `L = ${result.values.L}`);
});

test('E12 snapping returns stock values and never beats the continuous optimum', () => {
  const problem = rlcProblem(rlcTarget());
  const result = solve(problem, { R: 220, L: 10e-3, C: 1e-6 });
  const snapped = snapToE12(problem, result.values);
  assert.ok(isE12(snapped.values.R) && isE12(snapped.values.L));
  assert.equal(snapped.values.C, 1e-6);
  assert.ok(snapped.lossAfter >= snapped.lossBefore);
  assert.equal(snapped.combos, 4);
});

test('identifiability: all of R, L, C free is under-determined, C locked is not', () => {
  const target = rlcTarget();
  const open = rlcProblem(target, {});
  const flat = identifiability(open, open.evaluate(open.uFromValues({ R: 36, L: 30e-3, C: 1e-6 })));
  assert.equal(flat.determined, false);
  const pinned = rlcProblem(target);
  const ok = identifiability(pinned, pinned.evaluate(pinned.uFromValues({ R: 36, L: 30e-3, C: 1e-6 })));
  assert.equal(ok.determined, true);
});

test('Adam also converges, but needs far more iterations than Levenberg–Marquardt', () => {
  const problem = rlcProblem(rlcTarget());
  const start = problem.uFromValues({ R: 60, L: 22e-3, C: 1e-6 });
  const a = adam(problem, start);
  assert.ok(Math.sqrt(a.final.loss) < 0.05, `rms ${Math.sqrt(a.final.loss)}`);
  const lm = solve(problem, { R: 60, L: 22e-3, C: 1e-6 });
  assert.ok(lm.stats.iterations < a.history.length / 5);
});

// ---- topology selection ----
const candidates = () => PRESETS.map((p) => ({ id: p.id, circuit: p.build(), probe: p.probe, params: p.params.map((q) => ({ ...q })) }));
const responseOf = (preset, T) => {
  const values = Object.fromEntries(preset.params.map((p) => [p.name, preset.example[p.name] ?? p.value]));
  return Float64Array.from(simulate(Real, preset.build(), values, { T, steps: STEPS, probe: preset.probe, oversample: OVERSAMPLE }).y);
};

for (const id of ['rlc', 'rc', 'bandpass', 'divider']) {
  test(`given only a ${id} waveform, the search picks the ${id} circuit`, () => {
    const preset = PRESETS.find((p) => p.id === id);
    const choice = chooseCircuit(candidates(), { T: preset.T, steps: STEPS, target: responseOf(preset, preset.T) });
    assert.equal(choice.winner.id, id);
    assert.ok(choice.winner.rms < 1e-3, `rms ${choice.winner.rms}`);
    assert.equal(choice.ranking.length, PRESETS.length);
  });
}

test('a two-pole S-curve is matched by a two-pole circuit, never by a single RC', () => {
  const preset = PRESETS.find((p) => p.id === 'ladder');
  const choice = chooseCircuit(candidates(), { T: preset.T, steps: STEPS, target: responseOf(preset, preset.T) });
  assert.ok(['ladder', 'rlc'].includes(choice.winner.id), choice.winner.id);
  assert.ok(choice.winner.rms < 5e-3);
});

// ---- tolerance band ----
test('the first-order tolerance band agrees with brute-force corner simulation', () => {
  const circuit = rlcNet();
  const values = { R: 36, L: 30e-3, C: 1e-6 };
  const opts = { T: 10e-3, steps: 300, probe: ['out', 'gnd'] };
  const band = toleranceBand({ circuit, values, ...opts, tolerance: 0.05 });
  // every corner of the ±5 % box
  const worst = new Float64Array(opts.steps);
  for (let mask = 0; mask < 8; mask++) {
    const v = {};
    ['R', 'L', 'C'].forEach((n, j) => {
      v[n] = values[n] * (mask & (1 << j) ? 1.05 : 1 / 1.05);
    });
    const y = simulate(Real, circuit, v, { ...opts, oversample: 2 }).y;
    y.forEach((x, i) => {
      worst[i] = Math.max(worst[i], Math.abs(x - band.mid[i]));
    });
  }
  const corner = Math.max(...worst);
  assert.ok(band.worst > 0.85 * corner && band.worst < 1.2 * corner, `band ${band.worst} vs corners ${corner}`);
});

// ---- netlists ----
const LADDER3 = `* third-order low-pass
V1 in 0 step 5
Rs in a 50
L1 a b 10m ?
C1 b 0 1u
L2 b out 4.7m ?   ; trailing comment
Rl out gnd 50 free
.probe out`;

test('a netlist parses into a circuit the simulator can run', () => {
  const { circuit, params, probe, level } = parseNetlist(LADDER3);
  assert.equal(circuit.elements.length, 6);
  assert.deepEqual(circuit.unknowns(), ['v(in)', 'v(a)', 'v(b)', 'v(out)', 'i(V1)']);
  assert.deepEqual(params.filter((p) => !p.locked).map((p) => p.name), ['L1', 'L2', 'Rl']);
  assert.deepEqual(probe, ['out', 'gnd']);
  assert.equal(level, 5);
  const values = Object.fromEntries(params.map((p) => [p.name, p.value]));
  const { y } = simulate(Real, circuit, values, { T: 20e-3, steps: 400, probe });
  assert.ok(Math.abs(y[399] - 2.5) < 0.01, `settles at ${y[399]}`); // 50 Ω source into a 50 Ω load
});

test('the netlist form of a preset simulates identically to the preset', () => {
  const preset = PRESETS.find((p) => p.id === 'rlc');
  const { circuit, probe } = parseNetlist('Vs in 0 step 5\nR in a 220\nL a out 10m\nC out 0 1u\n.probe out');
  const values = { R: 220, L: 10e-3, C: 1e-6 };
  const a = simulate(Real, circuit, values, { T: 10e-3, steps: 200, probe }).y;
  const b = simulate(Real, preset.build(), values, { T: 10e-3, steps: 200, probe: preset.probe }).y;
  a.forEach((x, i) => assert.equal(x, b[i]));
});

test('a custom third-order circuit is tuned from its waveform alone', () => {
  const hidden = parseNetlist(LADDER3.replace('10m ?', '22m ?').replace('4.7m ?', '15m ?').replace('50 free', '120 free'));
  const hv = Object.fromEntries(hidden.params.map((p) => [p.name, p.value]));
  const target = Float64Array.from(simulate(Real, hidden.circuit, hv, { T: 10e-3, steps: 600, probe: hidden.probe, oversample: 2 }).y);
  const { circuit, params, probe } = parseNetlist(LADDER3);
  const problem = makeProblem({ circuit, probe, T: 10e-3, steps: 600, params, target });
  const result = solve(problem, Object.fromEntries(params.map((p) => [p.name, p.value])));
  assert.ok(Math.sqrt(result.final.loss) < 1e-6, `rms ${Math.sqrt(result.final.loss)}`);
  assert.ok(Math.abs(result.values.Rl / 120 - 1) < 1e-6);
});

test('netlist mistakes are reported with a line number and a fix', () => {
  const bad = (text, pattern) => assert.throws(() => parseNetlist(text), (e) => e instanceof NetlistError && pattern.test(e.message), text);
  bad('V1 in 0 step 5\nQ1 in out 1k\n.probe out', /Line 2: "Q1" is not a part/);
  bad('V1 in 0 step 5\nR1 in out\n.probe out', /Line 2: R1 needs two nodes and a value/);
  bad('V1 in 0 step 5\nR1 in out abc\n.probe out', /Line 2: "abc" is not a positive value/);
  bad('V1 in 0 step 5\nR1 in out 1k\nR1 out 0 1k', /Line 3: There are two parts named R1/);
  bad('R1 in out 1k\n.probe out', /Add a voltage source/);
  bad('V1 in 0 step 5\nR1 in mid 1k', /\.probe out/);
  bad('V1 in 0 step 5\nR1 in out 1k\n.probe nowhere', /no part is connected/);
  bad('V1 in 0 step 5\nV2 in 0 step 3\nR1 in out 1k\n.probe out', /no unique solution/);
});

test('SPICE export lists every part with plain-number values', () => {
  const preset = PRESETS.find((p) => p.id === 'rc');
  const text = toSpice(preset.build(), { R: 6800, C: 100e-9 }, { title: 'RC', T: 5e-3, steps: 1200, probe: preset.probe });
  assert.equal(text, '* RC\nVs in 0 PWL(0 0 1n 5)\nR1 in out 6800\nC1 out 0 1e-7\n.tran 0.000004167 0.005\n* output: v(out)\n.end\n');
});

// ---- frequency response (complex algebra on the same solver) ----
test('complex arithmetic: (1 + 2j)(3 − j) and its inverse', () => {
  const p = Complex.mul({ re: 1, im: 2 }, { re: 3, im: -1 });
  assert.deepEqual(p, { re: 5, im: 5 });
  const q = Complex.div(p, { re: 3, im: -1 });
  assert.ok(Math.abs(q.re - 1) < 1e-15 && Math.abs(q.im - 2) < 1e-15);
});

test('an RC low-pass is 3.01 dB down and lags 45 degrees at its cutoff', () => {
  const preset = PRESETS.find((p) => p.id === 'rc');
  const v = { R: 4.7e3, C: 100e-9 };
  const [h] = frequencyResponse(preset.build(), v, preset.probe, [1 / (2 * Math.PI * v.R * v.C)]);
  assert.ok(Math.abs(h.db - -3.0102999566) < 1e-8, `db ${h.db}`);
  assert.ok(Math.abs(h.phase - -45) < 1e-9, `phase ${h.phase}`);
});

test('a loaded divider has the divider ratio at low frequency and rolls off at 20 dB per decade', () => {
  const preset = PRESETS.find((p) => p.id === 'divider');
  const v = { R1: 5.1e3, R2: 9.1e3, C: 220e-9 };
  const [low, f1, f2] = frequencyResponse(preset.build(), v, preset.probe, [1e-3, 1e5, 1e6]);
  assert.ok(Math.abs(low.mag - 9.1 / 14.2) < 1e-9);
  assert.ok(Math.abs(f1.db - f2.db - 20) < 0.01, `slope ${f1.db - f2.db}`);
});

test('the band-pass peaks at 0 dB at its centre frequency', () => {
  const preset = PRESETS.find((p) => p.id === 'bandpass');
  const v = { L: 22e-3, C: 1e-6, R: 100 };
  const f0 = 1 / (2 * Math.PI * Math.sqrt(v.L * v.C));
  const resp = frequencyResponse(preset.build(), v, preset.probe, [f0 / 3, f0, f0 * 3]);
  assert.ok(Math.abs(resp[1].mag - 1) < 1e-12);
  assert.ok(resp[0].mag < 0.9 && resp[2].mag < 0.9);
  assert.equal(logSpace(10, 1e6, 6).map((x) => Math.round(x)).join(), '10,100,1000,10000,100000,1000000');
});

test('time and frequency agree: the step response settles at the DC gain', () => {
  const { circuit, params, probe } = parseNetlist(LADDER3);
  const values = Object.fromEntries(params.map((p) => [p.name, p.value]));
  const dc = frequencyResponse(circuit, values, probe, [1e-4])[0].mag;
  const { y } = simulate(Real, circuit, values, { T: 50e-3, steps: 500, probe });
  assert.ok(Math.abs(y[499] / 5 - dc) < 1e-6, `${y[499] / 5} vs ${dc}`);
});

// ---- sketches no circuit can follow ----
const rcNet = () => new Circuit().V('Vs', 'in', 'gnd', step(5)).R('R', 'in', 'out').C('C', 'out', 'gnd');
const dividerNet = () => new Circuit().V('Vs', 'in', 'gnd', step(5)).R('R1', 'in', 'out').R('R2', 'out', 'gnd').C('C', 'out', 'gnd');

test('the resting voltage follows from the resistors alone', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} vs ${b}`);
  near(restingVoltage(rcNet(), { R: 2200, C: 1e-7 }, ['out', 'gnd']), 5);
  near(restingVoltage(rlcNet(), { R: 36, L: 30e-3, C: 1e-6 }, ['out', 'gnd']), 5);
  near(restingVoltage(dividerNet(), { R1: 1000, R2: 3000, C: 1e-7 }, ['out', 'gnd']), 3.75);
  // a capacitor in series blocks direct current, so a high-pass output rests at zero
  const highPass = new Circuit().V('Vs', 'in', 'gnd', step(5)).C('C', 'in', 'out').R('R', 'out', 'gnd');
  near(restingVoltage(highPass, { R: 1000, C: 1e-6 }, ['out', 'gnd']), 0);
});

test('a node held only by capacitors has no resting voltage to report', () => {
  const capDivider = new Circuit().V('Vs', 'in', 'gnd', step(5)).C('C1', 'in', 'out').C('C2', 'out', 'gnd');
  assert.equal(restingVoltage(capDivider, { C1: 1e-6, C2: 1e-6 }, ['out', 'gnd']), null);
});

test('the resting voltage agrees with a long time-domain simulation', () => {
  const values = { R1: 1500, R2: 4700, C: 2.2e-7 };
  const { y } = simulate(Real, dividerNet(), values, { T: 50e-3, steps: 400, probe: ['out', 'gnd'], oversample: 2 });
  assert.ok(Math.abs(y.at(-1) - restingVoltage(dividerNet(), values, ['out', 'gnd'])) < 1e-4);
});

test('parts can move a divider\u2019s resting voltage but not an RC or RLC filter\u2019s', () => {
  assert.equal(restIsFixed(rcNet(), { R: 2200, C: 1e-7 }, ['out', 'gnd'], ['R', 'C']), true);
  assert.equal(restIsFixed(rlcNet(), { R: 36, L: 30e-3, C: 1e-6 }, ['out', 'gnd'], ['R', 'L', 'C']), true);
  assert.equal(restIsFixed(dividerNet(), { R1: 1000, R2: 3000, C: 1e-7 }, ['out', 'gnd'], ['R1', 'R2']), false);
});

test('a close fit is reported as a match and undrawn samples are ignored', () => {
  const target = rlcTarget();
  const y = Float64Array.from(target, (v) => v + 0.02);
  for (let i = 300; i < 600; i++) target[i] = NaN;
  const report = gapReport(target, y, 5);
  assert.equal(report.matched, true);
  assert.ok(Math.abs(report.rms - 0.02) < 1e-9);
});

test('a sketch that levels off above the input is fitted as closely as physics allows, and the reason is named', () => {
  // overshoot to about 6 V, then sit at 5.4 V: no RLC circuit fed a 5 V step can stay there
  const target = Float64Array.from({ length: 600 }, (_, i) => {
    const f = i / 600;
    return 5.4 * (1 - Math.exp(-9 * f)) + 1.4 * Math.exp(-(((f - 0.18) / 0.07) ** 2)) + 0.05 * Math.sin(40 * f);
  });
  const result = solve(rlcProblem(target), { R: 220, L: 10e-3, C: 1e-6 });
  const rest = restingVoltage(rlcNet(), result.values, ['out', 'gnd']);
  const report = gapReport(target, result.final.y, rest);
  assert.equal(report.matched, false);
  assert.equal(report.kind, 'level');
  assert.ok(Math.abs(report.rest - 5) < 1e-3, `rest ${report.rest}`);
  assert.ok(Math.abs(report.sketchLevel - 5.4) < 0.1, `sketch level ${report.sketchLevel}`);
  // the fit really is the closest: nudging either free part makes the error larger
  const problem = rlcProblem(target);
  const base = problem.lossOf(problem.simulateReal(result.values));
  for (const name of ['R', 'L']) {
    for (const factor of [0.97, 1.03]) {
      const moved = problem.lossOf(problem.simulateReal({ ...result.values, [name]: result.values[name] * factor }));
      assert.ok(moved >= base, `${name} x ${factor}: ${moved} < ${base}`);
    }
  }
});

test('a curve the circuit cannot trace is reported as a shape gap, not a level gap', () => {
  // a ringing sketch offered to a circuit that settled long ago at the same level
  const target = Float64Array.from({ length: 600 }, (_, i) => 5 + 1.5 * Math.sin(i / 12) * (i < 420 ? 1 : 0));
  const y = new Float64Array(600).fill(5);
  const report = gapReport(target, y, 5);
  assert.equal(report.matched, false);
  assert.equal(report.kind, 'shape');
});

test('a flat sketch away from the resting voltage is named as a level gap too', () => {
  // a hand-drawn flat line at 2 V, offered to a circuit that rests at 5 V
  const target = Float64Array.from({ length: 600 }, (_, i) => 2 + 0.01 * Math.sin(i / 7));
  const y = Float64Array.from({ length: 600 }, (_, i) => 5 * (1 - Math.exp(-i / 40)));
  const report = gapReport(target, y, 5);
  assert.equal(report.kind, 'level');
  assert.ok(Math.abs(report.sketchLevel - 2) < 0.02);
});

test('part shorthand such as 4k7 and 2M2 is read like 4.7k and 2.2M', () => {
  const near = (a, b) => assert.ok(Math.abs(a / b - 1) < 1e-12, `${a} vs ${b}`);
  near(parseEng('4k7'), 4700);
  near(parseEng('2M2'), 2.2e6);
  near(parseEng('4R7'), 4.7);
  near(parseEng('4n7'), 4.7e-9);
  near(parseEng('4.7k'), 4700);
  assert.ok(Number.isNaN(parseEng('k7')));
});

// ---- the search in slices ----
test('the search that pauses between slices returns exactly what the one-shot search returns', async () => {
  const target = rlcTarget();
  let pauses = 0;
  const quick = solve(rlcProblem(target), { R: 220, L: 10e-3, C: 1e-6 });
  const sliced = await solveAsync(rlcProblem(target), { R: 220, L: 10e-3, C: 1e-6 }, undefined, async () => {
    pauses++;
  });
  assert.deepEqual(sliced.values, quick.values);
  assert.equal(sliced.final.loss, quick.final.loss);
  assert.equal(sliced.stats.iterations, quick.stats.iterations);
  assert.equal(sliced.stats.realSims, quick.stats.realSims);
  // 300 sweeps in batches of 40, then four refinement runs: the caller gets a dozen chances to breathe
  assert.equal(pauses, 12);
});

test('fitting a circuit in slices picks the same values as fitting it in one go', async () => {
  const preset = PRESETS.find((p) => p.id === 'rlc');
  const candidate = () => ({ id: preset.id, circuit: preset.build(), probe: preset.probe, params: preset.params.map((q) => ({ ...q })) });
  const shared = { T: 10e-3, steps: STEPS, target: rlcTarget(), oversample: OVERSAMPLE };
  const quick = fitCircuit(candidate(), shared);
  const sliced = await fitCircuitAsync(candidate(), shared);
  assert.deepEqual(sliced.result.values, quick.result.values);
  assert.equal(sliced.rms, quick.rms);
});
