// M14 多特征统计模型的训练：逐号逻辑回归（L2，截距不惩罚），牛顿法（IRLS）。
// 走前训练：给第 t 期（下标）选号用的模型，只用下标 < floor(t/100)*100 的开奖训练；每 100 期重训一次。
import { numberFeatures } from "../../v2/app/core.js";

export const M14_BLOCK = 100, M14_T0 = 100, M14_LAMBDA = 1.0;

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => r.concat([b[i]]));
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
  return x;
}

// 预先算好每一期（下标 t）每个号的特征和标签（标签 = 第 t 期是否开出）
export function featureCache(D, upto, zone) {
  const n = zone === "f" ? 35 : 12, X = [], Y = [];
  for (let t = 0; t < upto; t++) {
    X.push(t >= M14_T0 ? numberFeatures(D, t, zone) : null);
    const y = new Uint8Array(n + 1);
    if (t < D.length) { const d = D[t]; if (zone === "f") for (let j = 2; j < 7; j++) y[d[j]] = 1; else { y[d[7]] = 1; y[d[8]] = 1; } }
    Y.push(y);
  }
  return { X, Y, n };
}

export function fitLogit(cache, cutoff, lambda = M14_LAMBDA) {
  const { X, Y, n } = cache, P = 9;
  let w = new Array(P).fill(0);
  for (let it = 0; it < 30; it++) {
    const H = Array.from({ length: P }, () => new Array(P).fill(0)), g = new Array(P).fill(0), x = new Array(P);
    for (let t = M14_T0; t < cutoff; t++) {
      const Xt = X[t], yt = Y[t];
      for (let num = 1; num <= n; num++) {
        x[0] = 1; for (let k = 0; k < 8; k++) x[k + 1] = Xt[num * 8 + k];
        let z = 0; for (let k = 0; k < P; k++) z += w[k] * x[k];
        const p = 1 / (1 + Math.exp(-z)), r = yt[num] - p, v = p * (1 - p);
        for (let a = 0; a < P; a++) { g[a] += r * x[a]; const va = v * x[a]; for (let b = a; b < P; b++) H[a][b] += va * x[b]; }
      }
    }
    for (let a = 0; a < P; a++) for (let b = 0; b < a; b++) H[a][b] = H[b][a];
    for (let a = 1; a < P; a++) { H[a][a] += lambda; g[a] -= lambda * w[a]; }
    const d = solve(H, g);
    let mx = 0;
    for (let k = 0; k < P; k++) { w[k] += d[k]; mx = Math.max(mx, Math.abs(d[k])); }
    if (mx < 1e-10) break;
  }
  return w;
}

// 返回 Map：块起点 k → { f: 权重, b: 权重, trained_end: k, rows }
export function trainBlocks(D, upto) {
  const cf = featureCache(D, upto, "f"), cb = featureCache(D, upto, "b"), out = new Map();
  for (let k = 2 * M14_BLOCK; k <= upto; k += M14_BLOCK) {
    out.set(k, { f: fitLogit(cf, Math.min(k, D.length)), b: fitLogit(cb, Math.min(k, D.length)), trained_end: Math.min(k, D.length), rows: (Math.min(k, D.length) - M14_T0) });
  }
  return out;
}
export function blockFor(blocks, t) {
  const k = Math.floor(t / M14_BLOCK) * M14_BLOCK;
  return blocks.get(k) || null;
}
