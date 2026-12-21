/**
 * Transient circuit simulation by Modified Nodal Analysis (MNA).
 *
 * Unknowns x = [node voltages..., source currents...].  Kirchhoff's current law at
 * every node plus one equation per voltage source gives  A·x = z.
 *
 * Capacitors and inductors are replaced each time step by a "companion model":
 * a conductance in parallel with a current source that remembers the past.
 *
 *   rule          capacitor G     inductor G     local error
 *   backward Euler    C/h            h/L           O(h²)   (first-order method)
 *   trapezoidal      2C/h           h/2L           O(h³)   (second-order method)
 *
 * With a fixed step the matrix A never changes, so it is LU-factorised once and
 * every time step costs only one forward/back substitution.
 *
 * All arithmetic goes through `alg`, so the same code produces plain numbers or
 * dual numbers (exact sensitivities to every component value).
 */

import { luFactor, luSolve } from './linalg.js';

/** Fraction of a step used to re-establish consistent currents after a source jump. */
const MICRO = 1e-6;

/**
 * Build the MNA matrix for a given step size and integration rule.
 * @param onStamp optional callback (element, row, col) for every matrix entry an element touches
 */
export function assemble(alg, circuit, values, h, rule = 'trap', onStamp) {
  return stampCircuit(
    alg,
    circuit,
    (el) => {
      const value = values[el.param];
      if (value === undefined) throw new Error(`No value for "${el.param}"`);
      if (el.type === 'R') return alg.div(alg.from(1), value);
      if (el.type === 'C') return alg.scale(value, (rule === 'be' ? 1 : 2) / h);
      return alg.div(alg.from(rule === 'be' ? h : h / 2), value);
    },
    onStamp,
  );
}

/**
 * The stamping itself, independent of what a part's conductance is. Transient analysis
 * passes companion-model conductances; AC analysis passes complex admittances.
 * @param conductanceOf (element) => conductance of an R, L or C in the given algebra
 */
export function stampCircuit(alg, circuit, conductanceOf, onStamp) {
  const nN = circuit.nodeCount - 1;
  const size = nN + circuit.sources.length;
  const zero = alg.from(0);
  const A = Array.from({ length: size }, () => new Array(size).fill(zero));

  const put = (r, c, v, el) => {
    A[r][c] = alg.add(A[r][c], v);
    if (onStamp) onStamp(el, r, c);
  };
  // conductance g between nodes a and b: +g on the diagonal, -g off the diagonal
  const stampG = (el, g) => {
    const a = el.a - 1;
    const b = el.b - 1;
    if (a >= 0) put(a, a, g, el);
    if (b >= 0) put(b, b, g, el);
    if (a >= 0 && b >= 0) {
      const ng = alg.neg(g);
      put(a, b, ng, el);
      put(b, a, ng, el);
    }
  };

  let k = 0;
  for (const el of circuit.elements) {
    switch (el.type) {
      case 'R':
      case 'C':
      case 'L':
        stampG(el, conductanceOf(el));
        break;
      case 'V': {
        const row = nN + k++;
        if (el.a > 0) {
          put(el.a - 1, row, alg.from(1), el);
          put(row, el.a - 1, alg.from(1), el);
        }
        if (el.b > 0) {
          put(el.b - 1, row, alg.from(-1), el);
          put(row, el.b - 1, alg.from(-1), el);
        }
        break;
      }
      default:
        throw new Error(`Unknown element type ${el.type}`);
    }
  }
  return { A, size, nN };
}

/**
 * Simulate from rest (capacitors discharged, no inductor current).
 *
 * @param alg     number algebra (Real or a dual algebra)
 * @param circuit netlist
 * @param values  { paramName: number-in-alg }
 * @param opts.T          simulated time span, seconds
 * @param opts.steps      number of output samples (at t = T/steps, 2T/steps, ..., T)
 * @param opts.probe      [nodeA, nodeB]: output is v(nodeA) - v(nodeB)
 * @param opts.method     'trap' (default) or 'be'
 * @param opts.oversample internal steps per output sample
 * @returns {{y: Array, h: number}} y[i] is the output at t = (i+1)·T/steps
 */
export function simulate(alg, circuit, values, { T, steps, probe, method = 'trap', oversample = 1 }) {
  const total = steps * oversample;
  const h = T / total;
  const nN = circuit.nodeCount - 1;
  const sources = circuit.sources;
  const size = nN + sources.length;
  const caps = circuit.elements.filter((e) => e.type === 'C');
  const inds = circuit.elements.filter((e) => e.type === 'L');
  const zero = alg.from(0);
  const pa = circuit.indexOf(probe[0]);
  const pb = circuit.indexOf(probe[1]);

  // One factorisation per (step size, rule), built lazily and reused for every step.
  const cache = new Map();
  const companion = (kind) => {
    if (!cache.has(kind)) {
      const rule = kind === 'trap' ? 'trap' : 'be';
      const dt = kind === 'micro' ? h * MICRO : h;
      cache.set(kind, {
        rule,
        lu: luFactor(alg, assemble(alg, circuit, values, dt, rule).A),
        gC: caps.map((c) => alg.scale(values[c.param], (rule === 'be' ? 1 : 2) / dt)),
        gL: inds.map((l) => alg.div(alg.from(rule === 'be' ? dt : dt / 2), values[l.param])),
      });
    }
    return cache.get(kind);
  };

  // Element state: voltage across (a - b) and current through (a -> b).
  const capState = caps.map(() => ({ v: zero, i: zero }));
  const indState = inds.map(() => ({ v: zero, i: zero }));

  const breaks = sources.flatMap((s) => s.waveform.breaks ?? []);
  const isBreak = (t) => breaks.some((tb) => Math.abs(tb - t) < h * 1e-6);

  const advance = (comp, sourceTime) => {
    const be = comp.rule === 'be';
    const z = new Array(size).fill(zero);
    const inject = (node, current) => {
      if (node > 0) z[node - 1] = alg.add(z[node - 1], current);
    };
    caps.forEach((c, k) => {
      const s = capState[k];
      const ieq = be ? alg.mul(comp.gC[k], s.v) : alg.add(alg.mul(comp.gC[k], s.v), s.i);
      inject(c.a, ieq);
      inject(c.b, alg.neg(ieq));
    });
    inds.forEach((l, k) => {
      const s = indState[k];
      const ieq = be ? s.i : alg.add(s.i, alg.mul(comp.gL[k], s.v));
      inject(l.a, alg.neg(ieq));
      inject(l.b, ieq);
    });
    sources.forEach((s, k) => {
      z[nN + k] = alg.from(s.waveform.at(sourceTime));
    });

    const x = luSolve(alg, comp.lu, z);
    const volt = (node) => (node > 0 ? x[node - 1] : zero);

    caps.forEach((c, k) => {
      const s = capState[k];
      const v = alg.sub(volt(c.a), volt(c.b));
      const dv = alg.sub(v, s.v);
      s.i = be ? alg.mul(comp.gC[k], dv) : alg.sub(alg.mul(comp.gC[k], dv), s.i);
      s.v = v;
    });
    inds.forEach((l, k) => {
      const s = indState[k];
      const v = alg.sub(volt(l.a), volt(l.b));
      s.i = be ? alg.add(s.i, alg.mul(comp.gL[k], v)) : alg.add(s.i, alg.mul(comp.gL[k], alg.add(v, s.v)));
      s.v = v;
    });
    return alg.sub(volt(pa), volt(pb));
  };

  const y = new Array(steps);
  for (let n = 0; n < total; n++) {
    const t0 = n * h;
    const t1 = (n + 1) * h;
    // A step that lands on a source jump is solved with the value just before the jump,
    // because capacitor voltages and inductor currents are continuous across it.
    const tSource = isBreak(t1) ? t1 - h / 2 : t1;
    let out;
    if (method === 'trap') {
      // The trapezoidal rule needs the capacitor currents and inductor voltages at the
      // start of the step. Right after a jump they change instantly, so one tiny
      // backward-Euler step (h × 1e-6) computes the consistent post-jump values.
      if (n === 0 || isBreak(t0)) advance(companion('micro'), t0);
      out = advance(companion('trap'), tSource);
    } else {
      out = advance(companion('be'), tSource);
    }
    if ((n + 1) % oversample === 0) y[(n + 1) / oversample - 1] = out;
  }
  return { y, h };
}
