/**
 * Why a best fit can still miss a sketch, in terms a person can check on the screen.
 *
 * A circuit of resistors, capacitors and inductors cannot draw every curve. Long after
 * its input has stopped changing, capacitors carry no current and inductors drop no
 * voltage, so the output comes to rest at a level set by the sources and the resistors
 * alone. A sketch that levels off anywhere else can never be matched, whatever the
 * parts. This module finds that resting level and says whether it is what stands
 * between a sketch and its closest fit.
 */

import { Real } from './algebra.js';
import { luFactor, luSolve } from './linalg.js';
import { stampCircuit } from './transient.js';

const OPEN = 1e-12; // siemens: a capacitor at rest passes no current
const SHORT = 1e6; // siemens: an inductor at rest drops no voltage

/** A fit counts as a match when its RMS error is within this share of the sketch's own swing. */
export const MATCH_FRACTION = 0.035;
/** ...and never demands better than this many volts, which is about the wobble of a steady hand. */
export const MATCH_FLOOR = 0.05;

/** Nodes that direct current can reach from ground: through resistors, inductors and sources, not capacitors. */
function dcReachable(circuit) {
  const seen = new Set([0]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const el of circuit.elements) {
      if (el.type === 'C') continue;
      if (seen.has(el.a) !== seen.has(el.b)) {
        seen.add(el.a);
        seen.add(el.b);
        grew = true;
      }
    }
  }
  return seen;
}

/**
 * The voltage the probe comes to rest at once every source has stopped changing.
 * @returns volts, or null when the probe has no direct-current path to ground
 *          (its resting level then depends on stored charge, not on the resistors)
 */
export function restingVoltage(circuit, values, probe) {
  const pa = circuit.indexOf(probe[0]);
  const pb = circuit.indexOf(probe[1]);
  const reach = dcReachable(circuit);
  if (!reach.has(pa) || !reach.has(pb)) return null;
  const { A, size, nN } = stampCircuit(Real, circuit, (el) => {
    if (el.type === 'R') return 1 / values[el.param];
    return el.type === 'C' ? OPEN : SHORT;
  });
  const z = new Array(size).fill(0);
  circuit.sources.forEach((s, k) => {
    z[nN + k] = s.waveform.at(Number.MAX_VALUE);
  });
  let x;
  try {
    x = luSolve(Real, luFactor(Real, A), z);
  } catch {
    return null;
  }
  const volt = (node) => (node > 0 ? x[node - 1] : 0);
  return volt(pa) - volt(pb);
}

/** True when no choice of the named parts can move the resting voltage. */
export function restIsFixed(circuit, values, probe, names) {
  const base = restingVoltage(circuit, values, probe);
  if (base === null) return false;
  const tol = 1e-4 * Math.max(1, Math.abs(base));
  for (const name of names) {
    for (const factor of [0.25, 4]) {
      const moved = restingVoltage(circuit, { ...values, [name]: values[name] * factor }, probe);
      if (moved === null || Math.abs(moved - base) > tol) return false;
    }
  }
  return true;
}

/**
 * Compares a sketch with its closest fit.
 * @param target drawn samples in volts, NaN where nothing was drawn
 * @param y the fitted output on the same grid
 * @param rest resting voltage of the fitted circuit, or null if unknown
 * @returns {{ matched, kind: 'none'|'level'|'shape', rms, swing, limit, sketchLevel?, rest? }}
 *   'level': the sketch has levelled off away from where the circuit rests
 *   'shape': the circuit cannot follow part of the drawing
 */
export function gapReport(target, y, rest = null) {
  const drawn = [];
  for (let i = 0; i < target.length; i++) if (Number.isFinite(target[i])) drawn.push(i);
  const M = drawn.length;
  if (M === 0) return { matched: true, kind: 'none', rms: 0, swing: 0, limit: MATCH_FLOOR };

  let lo = Infinity;
  let hi = -Infinity;
  let sq = 0;
  for (const i of drawn) {
    lo = Math.min(lo, target[i]);
    hi = Math.max(hi, target[i]);
    sq += (y[i] - target[i]) ** 2;
  }
  const rms = Math.sqrt(sq / M);
  const swing = hi - lo;
  const limit = Math.max(MATCH_FRACTION * swing, MATCH_FLOOR);
  if (rms <= limit) return { matched: true, kind: 'none', rms, swing, limit };

  // The last 40 % of the drawing: has the sketch settled, and where?
  const tail = drawn.slice(Math.floor(0.6 * M));
  let tLo = Infinity;
  let tHi = -Infinity;
  let sumSketch = 0;
  let sumFit = 0;
  for (const i of tail) {
    tLo = Math.min(tLo, target[i]);
    tHi = Math.max(tHi, target[i]);
    sumSketch += target[i];
    sumFit += y[i];
  }
  const sketchLevel = sumSketch / tail.length;
  const fitLevel = sumFit / tail.length;
  const settled = tHi - tLo <= Math.max(0.25 * swing, 4 * MATCH_FLOOR); // hand wobble allowed, and a flat line counts
  if (
    rest !== null &&
    settled &&
    Math.abs(sketchLevel - rest) > limit &&
    Math.abs(fitLevel - rest) < 0.5 * Math.abs(sketchLevel - rest)
  ) {
    return { matched: false, kind: 'level', rms, swing, limit, sketchLevel, rest };
  }
  return { matched: false, kind: 'shape', rms, swing, limit };
}
