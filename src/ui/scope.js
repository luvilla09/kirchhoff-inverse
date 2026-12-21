/**
 * The oscilloscope screen, which you can draw on.
 * White line = the target sketch (a reference waveform), yellow = what the circuit does.
 */

import { formatEng } from '../core/units.js';
import { COLORS, FONT_MONO, FONT_SANS, FONT_DISPLAY } from './theme.js';

const HINT_PERIOD = 4600; // ms for one loop of the "draw here" invitation

export class Scope {
  constructor(canvas, { steps, onSketchStart, onSketch, onSketchEnd }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.steps = steps;
    this.cb = { onSketchStart, onSketch, onSketchEnd };
    this.axes = { T: 5e-3, vMin: -2, vMax: 10, vDiv: 2, level: 5 };
    this.target = new Float64Array(steps).fill(NaN);
    this.trace = null;
    this.ghosts = [];
    this.band = null;
    this.enabled = true;
    this.margin = { left: 52, right: 14, top: 14, bottom: 30 };
    this.last = null;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    canvas.addEventListener('pointerdown', (e) => this.#down(e));
    canvas.addEventListener('pointermove', (e) => this.#move(e));
    canvas.addEventListener('pointerup', (e) => this.#up(e));
    canvas.addEventListener('pointercancel', (e) => this.#up(e));
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();

    // The invitation animates only while the screen is empty.
    const tick = () => {
      if (this.#hintVisible && !this.reducedMotion.matches && !document.hidden) this.draw();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  configure(axes) {
    Object.assign(this.axes, axes);
    this.draw();
  }

  setTarget(target) {
    this.target = target;
    this.draw();
  }

  setTrace(trace) {
    this.trace = trace;
  }

  /** Tolerance band around the trace: centre line and half-width per sample, or null to hide it. */
  setBand(mid, half) {
    this.band = mid ? { mid, half } : null;
  }

  addGhost(y, kind) {
    this.ghosts.push({ y, kind });
  }

  clearGhosts(kind) {
    this.ghosts = kind ? this.ghosts.filter((g) => g.kind !== kind) : [];
  }

  get hasSketch() {
    return this.target.some(Number.isFinite);
  }

  get #hintVisible() {
    return this.enabled && !this.drawing && !this.hasSketch;
  }

  resize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.w = w;
    this.h = h;
    this.draw();
  }

  get plot() {
    const m = this.margin;
    return { x: m.left, y: m.top, w: this.w - m.left - m.right, h: this.h - m.top - m.bottom };
  }

  xOf(i) {
    const p = this.plot;
    return p.x + ((i + 1) / this.steps) * p.w;
  }

  yOf(v) {
    const p = this.plot;
    const { vMin, vMax } = this.axes;
    return p.y + ((vMax - v) / (vMax - vMin)) * p.h;
  }

  #sample(e) {
    const r = this.canvas.getBoundingClientRect();
    const p = this.plot;
    const { vMin, vMax } = this.axes;
    const fx = (e.clientX - r.left - p.x) / p.w;
    const fy = (e.clientY - r.top - p.y) / p.h;
    const i = Math.max(0, Math.min(this.steps - 1, Math.round(fx * this.steps) - 1));
    const v = Math.max(vMin, Math.min(vMax, vMax - fy * (vMax - vMin)));
    return [i, v];
  }

  #down(e) {
    if (!this.enabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    this.drawing = true;
    this.last = null;
    this.cb.onSketchStart?.();
    this.#paint(e);
  }

  #move(e) {
    if (!this.drawing) return;
    e.preventDefault();
    this.#paint(e);
  }

  #up(e) {
    if (!this.drawing) return;
    this.drawing = false;
    this.last = null;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    this.cb.onSketchEnd?.();
  }

  /** Each time sample holds one voltage, so the sketch is always a function of time. */
  #paint(e) {
    const [i, v] = this.#sample(e);
    if (this.last) {
      const [i0, v0] = this.last;
      const a = Math.min(i0, i);
      const b = Math.max(i0, i);
      for (let j = a; j <= b; j++) this.target[j] = i === i0 ? v : v0 + ((v - v0) * (j - i0)) / (i - i0);
    } else {
      this.target[i] = v;
    }
    this.last = [i, v];
    this.cb.onSketch?.();
    this.draw();
  }

  #path(y) {
    const ctx = this.ctx;
    let pen = false;
    ctx.beginPath();
    for (let i = 0; i < this.steps; i++) {
      if (!Number.isFinite(y[i])) {
        pen = false;
        continue;
      }
      const px = this.xOf(i);
      const py = this.yOf(Math.max(this.axes.vMin - 1, Math.min(this.axes.vMax + 1, y[i])));
      if (pen) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
      pen = true;
    }
  }

  /** Stroke the current path with a soft glow underneath, like a phosphor trace. */
  #glow(color, width, blur) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = blur * this.dpr;
    ctx.lineWidth = width;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.stroke();
    ctx.restore();
  }

  /** Empty screen: a dashed example curve draws itself to show what to do. */
  #hint(p) {
    const ctx = this.ctx;
    const still = this.reducedMotion.matches;
    const phase = still ? 1 : (performance.now() % HINT_PERIOD) / HINT_PERIOD;
    const progress = Math.min(1, phase / 0.62);
    const fade = still || phase < 0.86 ? 1 : 1 - (phase - 0.86) / 0.14;
    const y0 = this.yOf(0);
    const amp = (y0 - p.y) * 0.44;
    const shape = (x) => y0 - amp * (1 - Math.exp(-5.2 * x) * Math.cos(21 * x));
    const n = 160;
    const last = Math.max(1, Math.round(progress * n));

    ctx.save();
    ctx.globalAlpha = 0.5 * fade;
    ctx.strokeStyle = COLORS.sketch;
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 7]);
    ctx.beginPath();
    for (let i = 0; i <= last; i++) {
      const x = i / n;
      const px = p.x + x * p.w;
      if (i) ctx.lineTo(px, shape(x));
      else ctx.moveTo(px, shape(x));
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (!still && progress < 1) {
      const x = last / n;
      ctx.globalAlpha = fade;
      ctx.fillStyle = COLORS.sketch;
      ctx.shadowColor = COLORS.sketch;
      ctx.shadowBlur = 14 * this.dpr;
      ctx.beginPath();
      ctx.arc(p.x + x * p.w, shape(x), 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    const small = this.w < 520;
    const cy = Math.min(p.y + p.h - 46, y0 - amp * 0.36);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = COLORS.text;
    // the display face is wide: shrink the title until it fits the plot, and centre it on small screens
    const title = 'Draw the output you want';
    let size = small ? 16 : 22;
    ctx.font = `800 ${size}px ${FONT_DISPLAY}`;
    while (size > 11 && ctx.measureText(title).width > p.w - 28) {
      size -= 1;
      ctx.font = `800 ${size}px ${FONT_DISPLAY}`;
    }
    const cx = p.x + p.w * (small ? 0.5 : 0.6);
    ctx.fillText(title, cx, cy);
    ctx.fillStyle = COLORS.textSoft;
    ctx.font = `${small ? 12 : 14}px ${FONT_SANS}`;
    ctx.fillText(small ? 'Drag across the screen.' : 'Drag across the screen with a mouse or a finger.', cx, cy + (small ? 22 : 28));
  }

  draw() {
    if (!this.w) return;
    const ctx = this.ctx;
    const p = this.plot;
    const { T, vMin, vMax, vDiv, level } = this.axes;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);

    // screen glass
    const glass = ctx.createRadialGradient(this.w * 0.5, this.h * 0.42, 0, this.w * 0.5, this.h * 0.42, Math.max(this.w, this.h) * 0.72);
    glass.addColorStop(0, COLORS.screenGlow);
    glass.addColorStop(1, COLORS.screen);
    ctx.fillStyle = glass;
    ctx.fillRect(0, 0, this.w, this.h);

    // graticule
    const nT = 10;
    const nV = Math.round((vMax - vMin) / vDiv);
    const line = (x1, y1, x2, y2) => {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    ctx.lineWidth = 1;
    ctx.strokeStyle = COLORS.gridSoft;
    for (let i = 0; i <= nT * 5; i++) {
      if (i % 5 === 0) continue;
      const x = Math.round(p.x + (i / (nT * 5)) * p.w) + 0.5;
      line(x, p.y, x, p.y + p.h);
    }
    for (let i = 0; i <= nV * 5; i++) {
      if (i % 5 === 0) continue;
      const y = Math.round(p.y + (i / (nV * 5)) * p.h) + 0.5;
      line(p.x, y, p.x + p.w, y);
    }
    ctx.strokeStyle = COLORS.grid;
    ctx.fillStyle = COLORS.textSoft;
    ctx.font = `11px ${FONT_MONO}`;
    ctx.textBaseline = 'top';
    for (let i = 0; i <= nT; i++) {
      const x = Math.round(p.x + (i / nT) * p.w) + 0.5;
      line(x, p.y, x, p.y + p.h);
      if (i % (this.w < 520 ? 5 : 2) === 0) {
        ctx.textAlign = i === 0 ? 'left' : i === nT ? 'right' : 'center';
        ctx.fillText(formatEng((i / nT) * T, 's', { trim: true }), x, p.y + p.h + 9);
      }
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= nV; i++) {
      const v = vMax - i * vDiv;
      const y = Math.round(this.yOf(v)) + 0.5;
      line(p.x, y, p.x + p.w, y);
      ctx.fillText(`${v} V`, p.x - 9, y);
    }
    // zero-volt axis with tick marks, as on a real graticule
    ctx.strokeStyle = COLORS.frame;
    const yZero = Math.round(this.yOf(0)) + 0.5;
    line(p.x, yZero, p.x + p.w, yZero);
    for (let i = 0; i <= nT * 5; i++) {
      const x = Math.round(p.x + (i / (nT * 5)) * p.w) + 0.5;
      const half = i % 5 === 0 ? 5 : 2.5;
      line(x, yZero - half, x, yZero + half);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(p.x, p.y, p.w, p.h);
    ctx.clip();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // the input step
    ctx.setLineDash([5, 6]);
    ctx.strokeStyle = 'rgba(151, 163, 185, 0.6)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(p.x + 1, this.yOf(0));
    ctx.lineTo(p.x + 1, this.yOf(level));
    ctx.lineTo(p.x + p.w, this.yOf(level));
    ctx.stroke();
    ctx.setLineDash([]);

    // earlier attempts linger like phosphor persistence: older ones are dimmer
    const stepGhosts = this.ghosts.filter((g) => g.kind === 'step').length;
    let seen = 0;
    ctx.lineWidth = 1.1;
    for (const g of this.ghosts) {
      if (g.kind === 'scan') {
        ctx.strokeStyle = 'rgba(63, 208, 255, 0.11)';
      } else if (g.kind === 'candidate') {
        ctx.strokeStyle = 'rgba(63, 208, 255, 0.55)';
      } else {
        seen++;
        ctx.strokeStyle = `rgba(255, 210, 63, ${(0.08 + 0.3 * (seen / stepGhosts)).toFixed(3)})`;
      }
      this.#path(g.y);
      ctx.stroke();
    }

    // where the output can land when real parts are a few percent off
    if (this.band) {
      const { mid, half } = this.band;
      const clampV = (v) => Math.max(this.axes.vMin - 1, Math.min(this.axes.vMax + 1, v));
      ctx.fillStyle = 'rgba(255, 210, 63, 0.16)';
      ctx.beginPath();
      for (let i = 0; i < this.steps; i++) ctx.lineTo(this.xOf(i), this.yOf(clampV(mid[i] + half[i])));
      for (let i = this.steps - 1; i >= 0; i--) ctx.lineTo(this.xOf(i), this.yOf(clampV(mid[i] - half[i])));
      ctx.closePath();
      ctx.fill();
    }

    const sketched = this.hasSketch;

    // the gap between sketch and circuit, shaded
    if (sketched && this.trace) {
      ctx.fillStyle = COLORS.gap;
      let start = -1;
      for (let i = 0; i <= this.steps; i++) {
        const ok = i < this.steps && Number.isFinite(this.target[i]) && Number.isFinite(this.trace[i]);
        if (ok && start < 0) start = i;
        if (!ok && start >= 0) {
          ctx.beginPath();
          for (let j = start; j < i; j++) ctx.lineTo(this.xOf(j), this.yOf(this.target[j]));
          for (let j = i - 1; j >= start; j--) ctx.lineTo(this.xOf(j), this.yOf(this.trace[j]));
          ctx.closePath();
          ctx.fill();
          start = -1;
        }
      }
    }

    // the sketch: a white reference waveform
    if (sketched) {
      ctx.globalAlpha = 0.92;
      this.#path(this.target);
      this.#glow(COLORS.sketch, 2.6, 7);
      ctx.globalAlpha = 1;
    }

    // the circuit's real output
    if (this.trace) {
      this.#path(this.trace);
      this.#glow(COLORS.trace, 2.5, 13);
    }
    ctx.restore();

    ctx.strokeStyle = COLORS.frame;
    ctx.lineWidth = 1;
    ctx.strokeRect(p.x + 0.5, p.y + 0.5, p.w - 1, p.h - 1);

    if (this.#hintVisible) this.#hint(p);
  }
}
