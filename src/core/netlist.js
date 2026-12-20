/**
 * Text netlists in and out.
 *
 *   parseNetlist  a small SPICE-like language, so any linear circuit can be simulated
 *                 and tuned, not only the built-in presets
 *   toSpice       export the current design for LTspice or ngspice
 *
 * Example
 *   * third-order low-pass
 *   V1 in 0 step 5
 *   Rs in a 50
 *   L1 a b 10m ?        <- "?" means: let the solver choose this value
 *   C1 b 0 1u
 *   .probe out
 */

import { Real } from './algebra.js';
import { Circuit, step } from './circuit.js';
import { simulate } from './transient.js';
import { parseEng } from './units.js';

export class NetlistError extends Error {
  constructor(message, line) {
    super(line ? `Line ${line}: ${message}` : message);
    this.name = 'NetlistError';
    this.line = line ?? null;
  }
}

const RANGES = {
  R: { min: 1, max: 1e6, unit: 'Ω' },
  L: { min: 1e-4, max: 1, unit: 'H' },
  C: { min: 1e-9, max: 1e-4, unit: 'F' },
};
const GROUND = new Set(['0', 'gnd', 'ground']);
const nodeName = (n) => (GROUND.has(n.toLowerCase()) ? 'gnd' : n);

/**
 * @returns {{circuit: Circuit, params: object[], probe: [string, string], level: number}}
 * @throws {NetlistError} with the line number and a fix the user can act on
 */
export function parseNetlist(text, { maxElements = 16, maxFree = 8 } = {}) {
  const circuit = new Circuit();
  const params = [];
  let probe = null;
  let level = null;

  String(text)
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const lineNo = index + 1;
      const line = raw.replace(/[;#].*$/, '').trim();
      if (!line || line.startsWith('*')) return;
      const tok = line.split(/\s+/);
      const head = tok[0];

      if (head.startsWith('.')) {
        const directive = head.toLowerCase();
        if (directive === '.probe') {
          if (!tok[1]) throw new NetlistError('.probe needs a node name, for example ".probe out".', lineNo);
          probe = [nodeName(tok[1]), nodeName(tok[2] ?? '0')];
        } else if (directive !== '.end' && directive !== '.tran') {
          throw new NetlistError(`"${head}" is not a directive I know. Use .probe to choose the output node.`, lineNo);
        }
        return;
      }

      const type = head[0].toUpperCase();
      if (!'RLCV'.includes(type) || !/^[A-Za-z]\w*$/.test(head)) {
        throw new NetlistError(`"${head}" is not a part I know. Part names start with R, L, C or V.`, lineNo);
      }
      if (tok.length < 4) {
        throw new NetlistError(`${head} needs two nodes and a value, for example "${head} in out ${type === 'V' ? 'step 5' : '1k'}".`, lineNo);
      }
      const a = nodeName(tok[1]);
      const b = nodeName(tok[2]);
      if (a === b) throw new NetlistError(`${head} connects node "${tok[1]}" to itself.`, lineNo);
      if (circuit.elements.some((e) => e.name.toLowerCase() === head.toLowerCase())) {
        throw new NetlistError(`There are two parts named ${head}. Give each part its own name.`, lineNo);
      }
      if (circuit.elements.length >= maxElements) {
        throw new NetlistError(`This page handles up to ${maxElements} parts.`, lineNo);
      }

      if (type === 'V') {
        const rest = tok.slice(3).filter((t) => !/^(step|dc)$/i.test(t));
        const volts = parseEng(rest[0] ?? '');
        if (!Number.isFinite(volts) || volts === 0) {
          throw new NetlistError(`${head} needs a step height in volts, for example "${head} in 0 step 5".`, lineNo);
        }
        circuit.V(head, a, b, step(volts));
        level ??= volts;
        return;
      }

      const value = parseEng(tok[3]);
      if (!Number.isFinite(value) || value <= 0) {
        throw new NetlistError(`"${tok[3]}" is not a positive value. Write it like 4.7k, 100n or 22m.`, lineNo);
      }
      const flag = (tok[4] ?? '').toLowerCase();
      if (flag && !['?', 'free', 'fixed'].includes(flag)) {
        throw new NetlistError(`After the value write "?" to let the solver choose ${head}, or nothing to keep it fixed.`, lineNo);
      }
      const range = RANGES[type];
      circuit[type](head, a, b);
      params.push({
        name: head,
        unit: range.unit,
        value,
        min: Math.min(range.min, value / 10),
        max: Math.max(range.max, value * 10),
        locked: !(flag === '?' || flag === 'free'),
      });
    });

  if (!circuit.sources.length) throw new NetlistError('Add a voltage source, for example "V1 in 0 step 5".');
  if (!params.length) throw new NetlistError('Add at least one resistor, capacitor or inductor.');
  if (!probe) {
    if (!circuit.nodeNames.includes('out')) throw new NetlistError('Say where to measure the output with a line like ".probe out".');
    probe = ['out', 'gnd'];
  }
  for (const n of probe) {
    if (!circuit.nodeNames.includes(n)) throw new NetlistError(`.probe names node "${n}", but no part is connected to it.`);
  }
  if (params.filter((p) => !p.locked).length > maxFree) {
    throw new NetlistError(`At most ${maxFree} parts can be marked "?" at once.`);
  }

  // A trial run catches circuits that have no unique solution before the page uses them.
  try {
    const values = Object.fromEntries(params.map((p) => [p.name, p.value]));
    const { y } = simulate(Real, circuit, values, { T: 1e-3, steps: 8, probe });
    if (!y.every(Number.isFinite)) throw new Error('not finite');
  } catch {
    throw new NetlistError('This circuit has no unique solution. Check for a node that connects to nothing else, or two voltage sources in a loop.');
  }

  return { circuit, params, probe, level };
}

/** SPICE netlist of a circuit with its current values, for checking the design in another simulator. */
export function toSpice(circuit, values, { title = 'Kirchhoff inverse export', T, steps = 1200, probe } = {}) {
  const node = (n) => (n === 'gnd' ? '0' : n);
  const num = (x) => String(Number(x.toPrecision(4)));
  const lines = [`* ${title}`];
  const used = new Set();
  for (const el of circuit.elements) {
    let name = el.name.length > 1 ? el.name : `${el.name}1`;
    while (used.has(name.toLowerCase())) name += '_';
    used.add(name.toLowerCase());
    const [a, b] = el.nodes.map(node);
    if (el.type === 'V') lines.push(`${name} ${a} ${b} PWL(0 0 1n ${num(el.waveform.at(1))})`);
    else lines.push(`${name} ${a} ${b} ${num(values[el.param])}`);
  }
  if (T) lines.push(`.tran ${num(T / steps)} ${num(T)}`);
  if (probe) lines.push(`* output: v(${node(probe[0])})${probe[1] !== 'gnd' ? ` - v(${node(probe[1])})` : ''}`);
  lines.push('.end');
  return `${lines.join('\n')}\n`;
}
