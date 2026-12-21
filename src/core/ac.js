/**
 * Frequency response by AC analysis.
 *
 * For a sine wave at angular frequency ω, a capacitor is the admittance jωC and an
 * inductor 1/(jωL). Kirchhoff's laws keep the same matrix form A·x = z, only with
 * complex entries. So this module reuses the transient simulator's stamping code and
 * the generic LU solver, and just hands them the `Complex` algebra.
 *
 * One simulator core, three number systems:
 *   Real     -> waveform in time
 *   Dual     -> waveform and its exact derivatives
 *   Complex  -> gain and phase against frequency
 */

import { Complex } from './algebra.js';
import { luFactor, luSolve } from './linalg.js';
import { stampCircuit } from './transient.js';

/** n frequencies spaced evenly on a logarithmic axis. */
export const logSpace = (fMin, fMax, n) => Array.from({ length: n }, (_, i) => fMin * (fMax / fMin) ** (i / (n - 1)));

/**
 * H(f) = output / source for a unit sine at every source.
 * @returns [{ f, mag, db, phase }]  phase in degrees
 */
export function frequencyResponse(circuit, values, probe, freqs) {
  const nN = circuit.nodeCount - 1;
  const pa = circuit.indexOf(probe[0]);
  const pb = circuit.indexOf(probe[1]);
  const zero = Complex.from(0);
  return freqs.map((f) => {
    const w = 2 * Math.PI * f;
    const { A, size } = stampCircuit(Complex, circuit, (el) => {
      const x = values[el.param];
      if (el.type === 'R') return { re: 1 / x, im: 0 };
      if (el.type === 'C') return { re: 0, im: w * x };
      return { re: 0, im: -1 / (w * x) };
    });
    const z = Array.from({ length: size }, (_, i) => Complex.from(i >= nN ? 1 : 0));
    const x = luSolve(Complex, luFactor(Complex, A), z);
    const volt = (node) => (node > 0 ? x[node - 1] : zero);
    const h = Complex.sub(volt(pa), volt(pb));
    const mag = Math.hypot(h.re, h.im);
    return { f, mag, db: 20 * Math.log10(Math.max(mag, 1e-12)), phase: (Math.atan2(h.im, h.re) * 180) / Math.PI };
  });
}
