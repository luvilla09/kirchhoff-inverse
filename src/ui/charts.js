/** Small line charts on canvas, drawn like the oscilloscope screen. */

import { formatEng } from '../core/units.js';
import { COLORS, FONT_MONO, FONT_SANS } from './theme.js';

function setup(canvas) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h, dpr };
}

function niceStep(span, target) {
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag;
}

/**
 * @param spec.series  [{ ys, color, width }]  x is the sample index
 * @param spec.yLog    logarithmic vertical axis
 * @param spec.yRange  [lo, hi] fixed vertical range, with a tick every spec.yStep
 * @param spec.tickFormat  (value) => label, instead of engineering notation
 * @param spec.unit    unit for the tick labels
 * @param spec.xTicks  [{ at: 0..1, label }]
 * @param spec.empty   text shown when there is nothing to plot
 */
export function lineChart(canvas, { series, yLog = false, yRange = null, yStep = 1, tickFormat = null, unit = '', xTicks = [], empty = '', dots = false }) {
  const { ctx, w, h, dpr } = setup(canvas);
  if (!w || !h) return;
  const m = { left: 62, right: 14, top: 14, bottom: 26 };
  const p = { x: m.left, y: m.top, w: w - m.left - m.right, h: h - m.top - m.bottom };
  ctx.fillStyle = COLORS.screen;
  ctx.fillRect(0, 0, w, h);

  const all = series.flatMap((s) => Array.from(s.ys)).filter((v) => Number.isFinite(v) && (!yLog || v > 0));
  const hasData = all.length > 0 && series.some((s) => s.ys.length > 0);

  let lo = 0;
  let hi = 1;
  let ticks = [];
  if (hasData) {
    if (yRange) {
      [lo, hi] = yRange;
      for (let v = lo; v <= hi + yStep / 1e6; v += yStep) ticks.push(v);
    } else if (yLog) {
      lo = Math.floor(Math.log10(Math.min(...all)) - 1e-9);
      hi = Math.ceil(Math.log10(Math.max(...all)) + 1e-9);
      if (hi === lo) hi = lo + 1;
      const every = Math.max(1, Math.ceil((hi - lo) / 5));
      for (let d = lo; d <= hi; d += every) ticks.push(d);
    } else {
      const top = Math.max(...all.map(Math.abs), 1e-12);
      const stepSize = niceStep(2 * top, 4);
      hi = Math.ceil(top / stepSize) * stepSize;
      lo = -hi;
      for (let v = lo; v <= hi + stepSize / 2; v += stepSize) ticks.push(Math.abs(v) < stepSize / 1e6 ? 0 : v);
    }
  }
  const yOf = (v) => p.y + ((hi - (yLog ? Math.log10(Math.max(v, 1e-300)) : v)) / (hi - lo)) * p.h;

  ctx.font = `10.5px ${FONT_MONO}`;
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const t of ticks) {
    const y = Math.round(p.y + ((hi - t) / (hi - lo)) * p.h) + 0.5;
    ctx.strokeStyle = !yLog && t === 0 ? COLORS.frame : COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(p.x, y);
    ctx.lineTo(p.x + p.w, y);
    ctx.stroke();
    ctx.fillStyle = COLORS.textSoft;
    ctx.fillText(tickFormat ? tickFormat(t) : formatEng(yLog ? 10 ** t : t, unit, { digits: 2, trim: true }), p.x - 7, y);
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const t of xTicks) {
    const x = Math.round(p.x + t.at * p.w) + 0.5;
    ctx.strokeStyle = COLORS.gridSoft;
    ctx.beginPath();
    ctx.moveTo(x, p.y);
    ctx.lineTo(x, p.y + p.h);
    ctx.stroke();
    ctx.fillStyle = COLORS.textSoft;
    ctx.textAlign = t.at === 0 ? 'left' : t.at === 1 ? 'right' : 'center';
    ctx.fillText(t.label, x, p.y + p.h + 6);
  }
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.strokeRect(p.x + 0.5, p.y + 0.5, p.w - 1, p.h - 1);

  if (!hasData) {
    ctx.fillStyle = COLORS.textSoft;
    ctx.font = `13px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(empty, p.x + p.w / 2, p.y + p.h / 2);
    return;
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(p.x, p.y, p.w, p.h);
  ctx.clip();
  ctx.lineJoin = 'round';
  for (const s of series) {
    const n = s.ys.length;
    if (!n) continue;
    const span = Math.max(1, (s.span ?? n) - 1);
    const xOf = (i) => p.x + (n === 1 && !s.span ? 0.5 : i / span) * p.w;
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = s.width ?? 2;
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i < n; i++) {
      const v = s.ys[i];
      if (!Number.isFinite(v) || (yLog && v <= 0)) {
        pen = false;
        continue;
      }
      if (pen) ctx.lineTo(xOf(i), yOf(v));
      else ctx.moveTo(xOf(i), yOf(v));
      pen = true;
    }
    ctx.shadowColor = s.color;
    ctx.shadowBlur = 9 * dpr;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.stroke();
    if (dots && n <= 40) {
      for (let i = 0; i < n; i++) {
        if (!Number.isFinite(s.ys[i]) || (yLog && s.ys[i] <= 0)) continue;
        ctx.beginPath();
        ctx.arc(xOf(i), yOf(s.ys[i]), 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}
