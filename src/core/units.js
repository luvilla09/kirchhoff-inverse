/** Engineering notation and the E12 preferred-number series. */

const PREFIXES = [
  [1e12, 'T'],
  [1e9, 'G'],
  [1e6, 'M'],
  [1e3, 'k'],
  [1, ''],
  [1e-3, 'm'],
  [1e-6, 'µ'],
  [1e-9, 'n'],
  [1e-12, 'p'],
  [1e-15, 'f'],
];

/**
 * 4700 -> "4.70 kΩ" (digits = 3). With trim: "4.7 kΩ".
 */
export function formatEng(x, unit = '', { digits = 3, trim = false } = {}) {
  if (!Number.isFinite(x)) return '–';
  if (x === 0) return `0 ${unit}`.trimEnd();
  const sign = x < 0 ? '−' : '';
  const a = Number(Math.abs(x).toPrecision(digits));
  let idx = PREFIXES.findIndex(([m]) => a >= m * (1 - 1e-12));
  if (idx < 0) idx = PREFIXES.length - 1;
  const [mult, prefix] = PREFIXES[idx];
  const mant = a / mult;
  const intDigits = Math.max(1, Math.floor(Math.log10(mant) + 1e-9) + 1);
  let text = mant.toFixed(Math.max(0, digits - intDigits));
  if (trim && text.includes('.')) text = text.replace(/\.?0+$/, '');
  return `${sign}${text} ${prefix}${unit}`.trimEnd();
}

const MULTIPLIER = {
  T: 1e12, G: 1e9, M: 1e6, k: 1e3, K: 1e3, '': 1,
  m: 1e-3, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, n: 1e-9, p: 1e-12, f: 1e-15,
};

/** "4.7k", "100 nF", "22mH", "1e-6", "0,47 µ" -> number. Returns NaN if it cannot be read. */
export function parseEng(text) {
  // the shorthand printed on parts and schematics: 4k7 = 4.7 k, 2M2 = 2.2 M, 4R7 = 4.7
  const infix = String(text).trim().match(/^(\d+)([RkKMmuµμnp])(\d+)$/);
  if (infix) return parseFloat(`${infix[1]}.${infix[3]}`) * (infix[2] === 'R' ? 1 : MULTIPLIER[infix[2]]);
  const m = String(text)
    .trim()
    .replace(',', '.')
    .replace('−', '-')
    .match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([TGMkKmuµμnpf]?)\s*(?:Ω|ohms?|[FHVs]|Hz)?$/);
  if (!m) return NaN;
  return parseFloat(m[1]) * MULTIPLIER[m[2]];
}

/** The E12 series: twelve values per decade, the resistor and capacitor values shops actually stock. */
export const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];

function e12Around(x) {
  const e = Math.floor(Math.log10(x));
  const out = [];
  for (let d = e - 1; d <= e + 1; d++) {
    for (const m of E12) out.push(Number((m * 10 ** d).toPrecision(3)));
  }
  return out;
}

/** The E12 values just below and just above x (one value if x is already on the series). */
export function e12Bracket(x) {
  const all = e12Around(x);
  const tol = 1e-9;
  const below = Math.max(...all.filter((v) => v <= x * (1 + tol)));
  const above = Math.min(...all.filter((v) => v >= x * (1 - tol)));
  return below === above ? [below] : [below, above];
}

/** Closest E12 value on a logarithmic scale. */
export function nearestE12(x) {
  const b = e12Bracket(x);
  if (b.length === 1) return b[0];
  return Math.log(x / b[0]) <= Math.log(b[1] / x) ? b[0] : b[1];
}

export function isE12(x) {
  return e12Bracket(x).length === 1;
}
