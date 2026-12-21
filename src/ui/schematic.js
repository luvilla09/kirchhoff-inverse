/** Draws a preset's schematic as SVG and keeps the value labels live. */

import { formatEng } from '../core/units.js';
import { V_STEP } from '../presets.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, text) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
};

const SYMBOL = 40; // drawn length of a component body

function symbolPath(type, len) {
  const s = (len - SYMBOL) / 2;
  const mid = len / 2;
  switch (type) {
    case 'R':
      return `M0 0H${s}l3.33-8l6.67 16l6.67-16l6.67 16l6.67-16l6.67 16l3.32-8H${len}`;
    case 'L':
      return `M0 0H${s}a5 5 0 0 1 10 0a5 5 0 0 1 10 0a5 5 0 0 1 10 0a5 5 0 0 1 10 0H${len}`;
    case 'C':
      return `M0 0H${mid - 4}M${mid - 4}-12V12M${mid + 4}-12V12M${mid + 4} 0H${len}`;
    default:
      return `M0 0H${len}`;
  }
}

export class Schematic {
  constructor(svg, { onHover }) {
    this.svg = svg;
    this.onHover = onHover;
    this.labels = {};
    this.groups = {};
  }

  clear() {
    this.svg.replaceChildren();
    this.labels = {};
    this.groups = {};
  }

  render(preset, circuit, colors) {
    const svg = this.svg;
    svg.replaceChildren();
    this.labels = {};
    this.groups = {};
    const { source, parts, wires, out, dots = [] } = preset.schematic;
    const types = Object.fromEntries(circuit.elements.map((e) => [e.name, e.type]));

    const wireGroup = el('g', { class: 'wire' });
    for (const [x1, y1, x2, y2] of wires) wireGroup.append(el('line', { x1, y1, x2, y2 }));
    wireGroup.append(el('line', { x1: out[0], y1: out[1], x2: out[2] - 5, y2: out[3] }));
    svg.append(wireGroup);

    // source: a circle with a small step inside, + on top
    const midY = (source.top + source.bottom) / 2;
    const src = el('g', { class: 'wire' });
    src.append(
      el('line', { x1: source.x, y1: source.top, x2: source.x, y2: midY - 16 }),
      el('line', { x1: source.x, y1: midY + 16, x2: source.x, y2: source.bottom }),
      el('circle', { cx: source.x, cy: midY, r: 16, fill: 'none' }),
      el('path', { d: `M${source.x - 8} ${midY + 5}h6v-10h10`, fill: 'none' }),
    );
    svg.append(src);
    svg.append(el('text', { x: source.x - 22, y: midY - 22, class: 'sch-note', 'text-anchor': 'end' }, '+'));
    svg.append(el('text', { x: source.x + 22, y: midY - 2, class: 'sch-name' }, 'Vs'));
    svg.append(el('text', { x: source.x + 22, y: midY + 13, class: 'sch-value' }, `${V_STEP} V step`));

    // ground
    const g = el('g', { class: 'wire' });
    const gx = source.x;
    const gy = source.bottom;
    g.append(
      el('line', { x1: gx, y1: gy, x2: gx, y2: gy + 10 }),
      el('line', { x1: gx - 11, y1: gy + 10, x2: gx + 11, y2: gy + 10 }),
      el('line', { x1: gx - 7, y1: gy + 15, x2: gx + 7, y2: gy + 15 }),
      el('line', { x1: gx - 3, y1: gy + 20, x2: gx + 3, y2: gy + 20 }),
    );
    svg.append(g);

    // output terminal
    svg.append(el('circle', { cx: out[2], cy: out[3], r: 4.5, class: 'terminal' }));
    svg.append(el('text', { x: out[2] + 9, y: out[3] + 4, class: 'sch-name' }, 'out'));

    // junction dots where three wires meet
    const junctions = [...dots, [out[0], out[1]]];
    for (const [x, y] of junctions) svg.append(el('circle', { cx: x, cy: y, r: 3, class: 'dot' }));

    // components
    Object.entries(parts).forEach(([name, { from, to }]) => {
      const vertical = from[0] === to[0];
      const len = vertical ? to[1] - from[1] : to[0] - from[0];
      const color = colors[name];
      const group = el('g', { class: 'part-symbol', 'data-name': name, style: `--c:${color}` });
      const transform = `translate(${from[0]} ${from[1]})${vertical ? ' rotate(90)' : ''}`;
      group.append(el('path', { d: `M0 0H${len}`, class: 'hit', transform }));
      group.append(el('path', { d: symbolPath(types[name], len), class: 'body', fill: 'none', transform }));
      let nameText;
      let valueText;
      if (vertical) {
        const x = from[0] + 18;
        const y = (from[1] + to[1]) / 2;
        nameText = el('text', { x, y: y - 3, class: 'sch-name' }, name);
        valueText = el('text', { x, y: y + 13, class: 'sch-value' });
      } else {
        const x = (from[0] + to[0]) / 2;
        nameText = el('text', { x, y: from[1] - 31, class: 'sch-name', 'text-anchor': 'middle' }, name);
        valueText = el('text', { x, y: from[1] - 16, class: 'sch-value', 'text-anchor': 'middle' });
      }
      group.append(nameText, valueText);
      group.addEventListener('pointerenter', () => this.onHover?.(name));
      group.addEventListener('pointerleave', () => this.onHover?.(null));
      svg.append(group);
      this.labels[name] = valueText;
      this.groups[name] = group;
    });
  }

  update(params) {
    for (const p of params) {
      const label = this.labels[p.name];
      if (label) label.textContent = formatEng(p.value, p.unit);
      this.groups[p.name]?.classList.toggle('is-fixed', p.locked);
    }
  }

  highlight(name) {
    for (const [n, g] of Object.entries(this.groups)) g.classList.toggle('is-hot', n === name);
  }
}
