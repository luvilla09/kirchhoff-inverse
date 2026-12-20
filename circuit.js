/**
 * Netlist: named nodes and two-terminal elements.
 * Node "gnd" is the reference (index 0). Element values are looked up by parameter
 * name at simulation time, so one netlist can be simulated with many value sets.
 */

export class Circuit {
  constructor() {
    this.nodeNames = ['gnd'];
    this.elements = [];
  }

  node(name) {
    let i = this.nodeNames.indexOf(name);
    if (i < 0) {
      i = this.nodeNames.length;
      this.nodeNames.push(name);
    }
    return i;
  }

  indexOf(name) {
    const i = this.nodeNames.indexOf(name);
    if (i < 0) throw new Error(`Unknown node "${name}"`);
    return i;
  }

  #add(type, name, a, b, extra) {
    if (this.elements.some((e) => e.name === name)) throw new Error(`Duplicate element name "${name}"`);
    this.elements.push({ type, name, a: this.node(a), b: this.node(b), nodes: [a, b], ...extra });
    return this;
  }

  /** Resistor between nodes a and b. */
  R(name, a, b, param = name) {
    return this.#add('R', name, a, b, { param });
  }

  /** Capacitor between nodes a and b. */
  C(name, a, b, param = name) {
    return this.#add('C', name, a, b, { param });
  }

  /** Inductor between nodes a and b. */
  L(name, a, b, param = name) {
    return this.#add('L', name, a, b, { param });
  }

  /** Independent voltage source: v(plus) - v(minus) = waveform.at(t). */
  V(name, plus, minus, waveform) {
    return this.#add('V', name, plus, minus, { waveform });
  }

  get nodeCount() {
    return this.nodeNames.length;
  }

  get sources() {
    return this.elements.filter((e) => e.type === 'V');
  }

  /** Labels of the MNA unknown vector x: node voltages, then one current per voltage source. */
  unknowns() {
    return [...this.nodeNames.slice(1).map((n) => `v(${n})`), ...this.sources.map((s) => `i(${s.name})`)];
  }
}

/** Source waveforms. `breaks` lists the instants where the value jumps. Values are right-continuous. */
export const dc = (V) => ({ kind: 'dc', at: () => V, breaks: [] });

export const step = (V, t0 = 0) => ({ kind: 'step', at: (t) => (t >= t0 ? V : 0), breaks: [t0] });

export const pulse = (V, tOn, tOff) => ({
  kind: 'pulse',
  at: (t) => (t >= tOn && t < tOff ? V : 0),
  breaks: [tOn, tOff],
});
