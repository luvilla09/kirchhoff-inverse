/**
 * Dense linear algebra, generic over a number algebra (see algebra.js).
 * The same LU routine solves the circuit equations on floats, on dual numbers,
 * and the small normal equations inside the optimiser.
 */

export class SingularMatrixError extends Error {
  constructor(column) {
    super(`Circuit matrix is singular (no pivot in column ${column}). Check for a floating node or a loop of voltage sources.`);
    this.name = 'SingularMatrixError';
  }
}

/**
 * LU factorisation with partial pivoting: P·A = L·U.
 * Pivots are chosen on the real part, so the pivot order is identical for floats and duals.
 */
export function luFactor(alg, A) {
  const n = A.length;
  const lu = A.map((row) => row.slice());
  const perm = Array.from({ length: n }, (_, i) => i);
  for (let k = 0; k < n; k++) {
    let p = k;
    let best = Math.abs(alg.val(lu[k][k]));
    for (let i = k + 1; i < n; i++) {
      const m = Math.abs(alg.val(lu[i][k]));
      if (m > best) {
        best = m;
        p = i;
      }
    }
    if (!(best > 1e-300)) throw new SingularMatrixError(k);
    if (p !== k) {
      [lu[p], lu[k]] = [lu[k], lu[p]];
      [perm[p], perm[k]] = [perm[k], perm[p]];
    }
    const pivot = lu[k][k];
    for (let i = k + 1; i < n; i++) {
      const f = alg.div(lu[i][k], pivot);
      lu[i][k] = f;
      for (let j = k + 1; j < n; j++) lu[i][j] = alg.sub(lu[i][j], alg.mul(f, lu[k][j]));
    }
  }
  return { n, lu, perm };
}

/** Solve A·x = b given the factorisation. Costs O(n²), so it is cheap to call every time step. */
export function luSolve(alg, factor, b) {
  const { n, lu, perm } = factor;
  const x = new Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[perm[i]];
    for (let j = 0; j < i; j++) s = alg.sub(s, alg.mul(lu[i][j], x[j]));
    x[i] = s;
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = x[i];
    for (let j = i + 1; j < n; j++) s = alg.sub(s, alg.mul(lu[i][j], x[j]));
    x[i] = alg.div(s, lu[i][i]);
  }
  return x;
}

/**
 * Eigen-decomposition of a small symmetric matrix by cyclic Jacobi rotations.
 * Used to detect when a target cannot pin down every component (a flat direction
 * in the least-squares problem).
 * @returns {{values:number[], vectors:number[][]}} vectors[i] is the eigenvector of values[i]
 */
export function symEig(S) {
  const n = S.length;
  const A = S.map((r) => Array.from(r));
  const V = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += A[p][q] * A[p][q];
    if (off < 1e-26) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(A[p][q]) < 1e-300) continue;
        const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let i = 0; i < n; i++) {
          const aip = A[i][p];
          const aiq = A[i][q];
          A[i][p] = c * aip - s * aiq;
          A[i][q] = s * aip + c * aiq;
        }
        for (let i = 0; i < n; i++) {
          const api = A[p][i];
          const aqi = A[q][i];
          A[p][i] = c * api - s * aqi;
          A[q][i] = s * api + c * aqi;
        }
        for (let i = 0; i < n; i++) {
          const vip = V[i][p];
          const viq = V[i][q];
          V[i][p] = c * vip - s * viq;
          V[i][q] = s * vip + c * viq;
        }
      }
    }
  }
  const values = A.map((row, i) => row[i]);
  const vectors = values.map((_, j) => V.map((row) => row[j]));
  return { values, vectors };
}
