/**
 * Preset circuits. Each one is an ordinary netlist for the core simulator plus
 * the data the page needs to draw it and to explain it.
 */

import { Circuit, step } from './core/circuit.js';
import { formatEng } from './core/units.js';

export const STEPS = 600; // output samples across the screen
export const OVERSAMPLE = 2; // internal time steps per sample
export const V_STEP = 5; // input step height, volts
export const DEFAULT_AXES = { vMin: -2, vMax: 10, vDiv: 2 };

/** Starting text for the "Your own netlist" tab: a circuit that is not among the presets. */
export const DEFAULT_NETLIST = `* Third-order low-pass filter.
* One part per line: name, node, node, value.
* A ? after a value lets the solver choose it.
V1 in 0 step 5
Rs in a 50
L1 a b 10m ?
C1 b 0 1u
L2 b out 4.7m ?
Rl out 0 50 ?
.probe out
`;

const R_RANGE = { min: 1, max: 1e6, unit: 'Ω' };
const C_RANGE = { min: 1e-9, max: 1e-4, unit: 'F' };
const L_RANGE = { min: 1e-4, max: 1, unit: 'H' };

const eng = (x, unit) => formatEng(x, unit, { digits: 3, trim: true });
const source = { x: 40, top: 50, bottom: 150 };

export const PRESETS = [
  {
    id: 'rlc',
    name: 'Series RLC',
    blurb: 'Rings before it settles. The resistor sets how fast the ringing dies, the inductor sets its pitch.',
    T: 10e-3,
    axes: { vMin: -2, vMax: 10, vDiv: 2 },
    build: () =>
      new Circuit().V('Vs', 'in', 'gnd', step(V_STEP)).R('R', 'in', 'a').L('L', 'a', 'out').C('C', 'out', 'gnd'),
    probe: ['out', 'gnd'],
    params: [
      { name: 'R', ...R_RANGE, max: 1e4, value: 220, locked: false },
      { name: 'L', ...L_RANGE, value: 10e-3, locked: false },
      { name: 'C', ...C_RANGE, value: 1e-6, locked: true },
    ],
    example: { R: 32, L: 26.5e-3 },
    derived: ({ R, L, C }) => {
      const zeta = (R / 2) * Math.sqrt(C / L);
      return `Natural frequency ${eng(1 / (2 * Math.PI * Math.sqrt(L * C)), 'Hz')}, damping ratio ${zeta.toPrecision(3)}${zeta < 1 ? ' (rings)' : ' (no ringing)'}.`;
    },
    schematic: {
      source,
      parts: { R: { from: [62, 50], to: [142, 50] }, L: { from: [152, 50], to: [232, 50] }, C: { from: [272, 50], to: [272, 150] } },
      wires: [[40, 50, 62, 50], [142, 50, 152, 50], [232, 50, 272, 50], [40, 150, 272, 150]],
      out: [272, 50, 322, 50],
    },
  },
  {
    id: 'rc',
    name: 'RC low-pass',
    blurb: 'The simplest lag: one time constant, no overshoot.',
    T: 5e-3,
    axes: { vMin: -2, vMax: 10, vDiv: 2 },
    build: () => new Circuit().V('Vs', 'in', 'gnd', step(V_STEP)).R('R', 'in', 'out').C('C', 'out', 'gnd'),
    probe: ['out', 'gnd'],
    params: [
      { name: 'R', ...R_RANGE, value: 2.2e3, locked: false },
      { name: 'C', ...C_RANGE, value: 100e-9, locked: true },
    ],
    example: { R: 6.6e3 },
    derived: ({ R, C }) => `Time constant ${eng(R * C, 's')}, cutoff ${eng(1 / (2 * Math.PI * R * C), 'Hz')}.`,
    schematic: {
      source,
      parts: { R: { from: [80, 50], to: [180, 50] }, C: { from: [250, 50], to: [250, 150] } },
      wires: [[40, 50, 80, 50], [180, 50, 250, 50], [40, 150, 250, 150]],
      out: [250, 50, 310, 50],
    },
  },
  {
    id: 'ladder',
    name: 'Two-stage RC',
    blurb: 'Two lags in a row give an S-shaped rise with a slow start.',
    T: 5e-3,
    axes: { vMin: -2, vMax: 10, vDiv: 2 },
    build: () =>
      new Circuit()
        .V('Vs', 'in', 'gnd', step(V_STEP))
        .R('R1', 'in', 'a')
        .C('C1', 'a', 'gnd')
        .R('R2', 'a', 'out')
        .C('C2', 'out', 'gnd'),
    probe: ['out', 'gnd'],
    params: [
      { name: 'R1', ...R_RANGE, value: 1e3, locked: false },
      { name: 'C1', ...C_RANGE, value: 100e-9, locked: true },
      { name: 'R2', ...R_RANGE, value: 1e3, locked: false },
      { name: 'C2', ...C_RANGE, value: 100e-9, locked: true },
    ],
    example: { R1: 2.4e3, R2: 9.1e3 },
    derived: ({ R1, C1, R2, C2 }) => {
      const a = R1 * C1 * R2 * C2;
      const b = R1 * C1 + R1 * C2 + R2 * C2;
      const d = Math.sqrt(b * b - 4 * a);
      return `Time constants ${eng((2 * a) / (b - d), 's')} and ${eng((2 * a) / (b + d), 's')}.`;
    },
    schematic: {
      source,
      parts: {
        R1: { from: [58, 50], to: [128, 50] },
        C1: { from: [144, 50], to: [144, 150] },
        R2: { from: [160, 50], to: [230, 50] },
        C2: { from: [262, 50], to: [262, 150] },
      },
      wires: [[40, 50, 58, 50], [128, 50, 160, 50], [230, 50, 262, 50], [40, 150, 262, 150]],
      out: [262, 50, 316, 50],
    },
  },
  {
    id: 'bandpass',
    name: 'RLC band-pass',
    blurb: 'Output across the resistor: a ping that swings and returns to zero.',
    T: 5e-3,
    axes: { vMin: -2, vMax: 4, vDiv: 1 },
    build: () =>
      new Circuit().V('Vs', 'in', 'gnd', step(V_STEP)).L('L', 'in', 'a').C('C', 'a', 'out').R('R', 'out', 'gnd'),
    probe: ['out', 'gnd'],
    params: [
      { name: 'L', ...L_RANGE, value: 4.7e-3, locked: false },
      { name: 'C', ...C_RANGE, value: 1e-6, locked: true },
      { name: 'R', ...R_RANGE, max: 1e4, value: 330, locked: false },
    ],
    example: { L: 22.6e-3, R: 96 },
    derived: ({ R, L, C }) => {
      const zeta = (R / 2) * Math.sqrt(C / L);
      return `Centre frequency ${eng(1 / (2 * Math.PI * Math.sqrt(L * C)), 'Hz')}, quality factor ${(1 / (2 * zeta)).toPrecision(3)}.`;
    },
    schematic: {
      source,
      parts: { L: { from: [62, 50], to: [142, 50] }, C: { from: [152, 50], to: [232, 50] }, R: { from: [272, 50], to: [272, 150] } },
      wires: [[40, 50, 62, 50], [142, 50, 152, 50], [232, 50, 272, 50], [40, 150, 272, 150]],
      out: [272, 50, 322, 50],
    },
  },
  {
    id: 'divider',
    name: 'Loaded divider',
    blurb: 'Settles below the input: two resistors set the final level, the capacitor slows the rise.',
    T: 5e-3,
    axes: { vMin: -2, vMax: 10, vDiv: 2 },
    build: () =>
      new Circuit()
        .V('Vs', 'in', 'gnd', step(V_STEP))
        .R('R1', 'in', 'out')
        .R('R2', 'out', 'gnd')
        .C('C', 'out', 'gnd'),
    probe: ['out', 'gnd'],
    params: [
      { name: 'R1', ...R_RANGE, value: 1e3, locked: false },
      { name: 'R2', ...R_RANGE, value: 1e3, locked: false },
      { name: 'C', ...C_RANGE, value: 220e-9, locked: true },
    ],
    example: { R1: 5.1e3, R2: 9.1e3 },
    derived: ({ R1, R2, C }) =>
      `Settles at ${eng((V_STEP * R2) / (R1 + R2), 'V')}, time constant ${eng(((R1 * R2) / (R1 + R2)) * C, 's')}.`,
    schematic: {
      source,
      parts: { R1: { from: [62, 50], to: [142, 50] }, R2: { from: [172, 50], to: [172, 150] }, C: { from: [284, 50], to: [284, 150] } },
      wires: [[40, 50, 62, 50], [142, 50, 284, 50], [40, 150, 284, 150]],
      out: [284, 50, 328, 50],
      dots: [[172, 50], [172, 150]],
    },
  },
];
