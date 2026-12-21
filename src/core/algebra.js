/**
 * Number algebras.
 *
 * The whole simulator (matrix assembly, LU factorisation, time stepping) is written
 * once against this small interface. Passing `Real` runs it on plain floats. Passing
 * `dualAlgebra(k)` runs the very same code on dual numbers, which carry the exact
 * derivative of every intermediate value with respect to k tunable components.
 *
 * A dual number is  a + b·ε  with  ε² = 0.  Here b is a vector of k partials, so one
 * simulation yields the output and its full gradient (forward-mode autodiff).
 */

const EMPTY = new Float64Array(0);

export const Real = Object.freeze({
  name: 'real',
  k: 0,
  from: (x) => x,
  variable: (x) => x,
  val: (a) => a,
  grad: () => EMPTY,
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  neg: (a) => -a,
  scale: (a, s) => a * s,
});

/**
 * Complex numbers, for the frequency response (see ac.js). The same solver code that runs
 * on floats and duals runs on these. `val` returns the magnitude, which LU pivoting needs.
 */
export const Complex = Object.freeze({
  name: 'complex',
  k: 0,
  from: (x) => ({ re: x, im: 0 }),
  val: (a) => Math.hypot(a.re, a.im),
  grad: () => EMPTY,
  add: (a, b) => ({ re: a.re + b.re, im: a.im + b.im }),
  sub: (a, b) => ({ re: a.re - b.re, im: a.im - b.im }),
  mul: (a, b) => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re }),
  div: (a, b) => {
    const d = b.re * b.re + b.im * b.im;
    return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
  },
  neg: (a) => ({ re: -a.re, im: -a.im }),
  scale: (a, s) => ({ re: a.re * s, im: a.im * s }),
});

export class Dual {
  /** @param {number} v value  @param {Float64Array} d partial derivatives */
  constructor(v, d) {
    this.v = v;
    this.d = d;
  }
}

/** Algebra of dual numbers with k derivative slots. */
export function dualAlgebra(k) {
  return Object.freeze({
    name: 'dual',
    k,
    /** A constant: derivative zero. */
    from: (x) => new Dual(x, new Float64Array(k)),
    /** An independent variable: slot j carries `seed` = d(value)/d(parameter j). */
    variable: (x, j, seed = 1) => {
      const d = new Float64Array(k);
      d[j] = seed;
      return new Dual(x, d);
    },
    val: (a) => a.v,
    grad: (a) => a.d,
    add: (a, b) => {
      const d = new Float64Array(k);
      for (let i = 0; i < k; i++) d[i] = a.d[i] + b.d[i];
      return new Dual(a.v + b.v, d);
    },
    sub: (a, b) => {
      const d = new Float64Array(k);
      for (let i = 0; i < k; i++) d[i] = a.d[i] - b.d[i];
      return new Dual(a.v - b.v, d);
    },
    // product rule: (ab)' = a'b + ab'
    mul: (a, b) => {
      const d = new Float64Array(k);
      for (let i = 0; i < k; i++) d[i] = a.d[i] * b.v + a.v * b.d[i];
      return new Dual(a.v * b.v, d);
    },
    // quotient rule: (a/b)' = (a' - (a/b) b') / b
    div: (a, b) => {
      const q = a.v / b.v;
      const d = new Float64Array(k);
      for (let i = 0; i < k; i++) d[i] = (a.d[i] - q * b.d[i]) / b.v;
      return new Dual(q, d);
    },
    neg: (a) => {
      const d = new Float64Array(k);
      for (let i = 0; i < k; i++) d[i] = -a.d[i];
      return new Dual(-a.v, d);
    },
    /** Multiply by a plain float. */
    scale: (a, s) => {
      const d = new Float64Array(k);
      for (let i = 0; i < k; i++) d[i] = a.d[i] * s;
      return new Dual(a.v * s, d);
    },
  });
}
