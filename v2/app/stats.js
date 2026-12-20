// 号码统计：形态、遗漏、共现、理论分布（全部 324,632 种前区组合逐一枚举）、随机性检验。
// D[i] = [期号, 日期, 前区 5 个, 后区 2 个]；统计窗口 [s, e) 只读这一段。
import * as C from "./core.js";

export const PRIMES = new Set([2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31]);
export const fr = (d) => [d[2], d[3], d[4], d[5], d[6]];
export const br = (d) => [d[7], d[8]];
const z3i = (x) => (x <= 12 ? 0 : x <= 24 ? 1 : 2);

// ---------------------------------------------------------------- 单注形态
export function frontShape(f, prevF) {
  let sum = 0, odd = 0, bigN = 0, prime = 0, consec = 0;
  const z3 = [0, 0, 0], z5 = [0, 0, 0, 0, 0], r3 = [0, 0, 0], tails = new Array(10).fill(0), gaps = [];
  for (let i = 0; i < 5; i++) {
    const x = f[i];
    sum += x; if (x % 2) odd++; if (x >= 18) bigN++; if (PRIMES.has(x)) prime++;
    z3[z3i(x)]++; z5[Math.floor((x - 1) / 7)]++; r3[x % 3]++; tails[x % 10]++;
    if (i) { gaps.push(x - f[i - 1]); if (x - f[i - 1] === 1) consec++; }
  }
  const diffs = new Set();
  for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) diffs.add(f[j] - f[i]);
  const o = { sum, span: f[4] - f[0], odd, big: bigN, prime, z3: z3.join(":"), z5: z5.join(":"), r012: r3.join(":"), consec,
    sameTail: tails.filter((c) => c >= 2).length, ac: diffs.size - 4, minGap: Math.min(...gaps), maxGap: Math.max(...gaps), gaps };
  if (prevF) { o.repeat = f.filter((x) => prevF.includes(x)).length; o.adjacent = f.filter((x) => !prevF.includes(x) && (prevF.includes(x - 1) || prevF.includes(x + 1))).length; }
  return o;
}
export function backShape(b, prevB) {
  const s = b.slice().sort((x, y) => x - y);
  let consec = 0; for (let i = 1; i < s.length; i++) if (s[i] - s[i - 1] === 1) consec++;
  const o = { sum: s.reduce((a, x) => a + x, 0), span: s[s.length - 1] - s[0], odd: s.filter((x) => x % 2).length, big: s.filter((x) => x >= 7).length, consec };
  if (prevB) o.repeat = s.filter((x) => prevB.includes(x)).length;
  return o;
}

// ---------------------------------------------------------------- 理论分布（公平开奖：每种组合机会相同）
let TF = null, TB = null;
const FRONT_KEYS = ["sum", "span", "odd", "big", "prime", "z3", "r012", "consec", "sameTail", "ac", "minGap", "maxGap"];
export function theoryFront() {
  if (TF) return TF;
  const M = Object.fromEntries(FRONT_KEYS.map((k) => [k, new Map()])), f = [0, 0, 0, 0, 0];
  let n = 0;
  for (f[0] = 1; f[0] <= 31; f[0]++) for (f[1] = f[0] + 1; f[1] <= 32; f[1]++) for (f[2] = f[1] + 1; f[2] <= 33; f[2]++) for (f[3] = f[2] + 1; f[3] <= 34; f[3]++) for (f[4] = f[3] + 1; f[4] <= 35; f[4]++) {
    const s = frontShape(f); n++;
    for (const k of FRONT_KEYS) M[k].set(s[k], (M[k].get(s[k]) || 0) + 1);
  }
  TF = {};
  for (const k of FRONT_KEYS) TF[k] = new Map([...M[k]].map(([v, c]) => [v, c / n]));
  TF.n = n;
  return TF;
}
export function theoryBack() {
  if (TB) return TB;
  const keys = ["sum", "span", "odd", "big", "consec"], M = Object.fromEntries(keys.map((k) => [k, new Map()]));
  let n = 0;
  for (let i = 1; i <= 12; i++) for (let j = i + 1; j <= 12; j++) { const s = backShape([i, j]); n++; for (const k of keys) M[k].set(s[k], (M[k].get(s[k]) || 0) + 1); }
  TB = {}; for (const k of keys) TB[k] = new Map([...M[k]].map(([v, c]) => [v, c / n]));
  return TB;
}
export const FRONT_SUM = { mean: 90, sd: Math.sqrt(450) }; // 前区和值：均值 5×18，方差 5×102×30/34

// ---------------------------------------------------------------- 卡方检验
function lnGamma(z) {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  z -= 1; let x = c[0]; for (let i = 1; i < 9; i++) x += c[i] / (z + i);
  const t = z + 7.5; return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
function gser(a, x) { let ap = a, sum = 1 / a, del = sum; for (let i = 0; i < 1000; i++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-15) break; } return sum * Math.exp(-x + a * Math.log(x) - lnGamma(a)); }
function gcf(a, x) {
  let b = x + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) { const an = -i * (i - a); b += 2; d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300; c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300; d = 1 / d; const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-15) break; }
  return Math.exp(-x + a * Math.log(x) - lnGamma(a)) * h;
}
export function chi2p(x, df) { if (!(x > 0) || df <= 0) return 1; const a = df / 2, y = x / 2; return y < a + 1 ? 1 - gser(a, y) : gcf(a, y); }
// 拟合优度：obs = Map(值 → 次数)，prob = Map(值 → 理论概率)；按值的顺序把期望 < 5 的相邻类合并
export function gof(obs, prob, order) {
  const keys = order || [...prob.keys()].sort((a, b) => (typeof a === "number" ? a - b : String(a).localeCompare(String(b))));
  const n = [...obs.values()].reduce((s, v) => s + v, 0);
  if (!n) return null;
  const groups = []; let cur = { o: 0, e: 0 };
  for (const k of keys) { cur.o += obs.get(k) || 0; cur.e += (prob.get(k) || 0) * n; if (cur.e >= 5) { groups.push(cur); cur = { o: 0, e: 0 }; } }
  if (cur.e > 0 || cur.o > 0) { if (groups.length) { groups[groups.length - 1].o += cur.o; groups[groups.length - 1].e += cur.e; } else groups.push(cur); }
  if (groups.length < 2) return { chi2: 0, df: 0, p: 1, n, groups: groups.length };
  const chi2 = groups.reduce((s, g) => s + (g.o - g.e) ** 2 / g.e, 0);
  return { chi2, df: groups.length - 1, p: chi2p(chi2, groups.length - 1), n, groups: groups.length };
}
export function contingency(pairs, rk, ck) {
  // pairs = [[行类, 列类]...]
  const R = new Map(rk.map((k, i) => [k, i])), Cm = new Map(ck.map((k, i) => [k, i])), T = rk.map(() => ck.map(() => 0));
  for (const [a, b] of pairs) T[R.get(a)][Cm.get(b)]++;
  const n = pairs.length, rs = T.map((r) => r.reduce((s, v) => s + v, 0)), cs = ck.map((_, j) => T.reduce((s, r) => s + r[j], 0));
  let chi2 = 0, minE = Infinity;
  for (let i = 0; i < rk.length; i++) for (let j = 0; j < ck.length; j++) { const e = (rs[i] * cs[j]) / n; minE = Math.min(minE, e); if (e > 0) chi2 += (T[i][j] - e) ** 2 / e; }
  const df = (rk.length - 1) * (ck.length - 1);
  return { T, rs, cs, n, chi2, df, p: chi2p(chi2, df), minE };
}

// ---------------------------------------------------------------- 窗口统计
export function windowOf(N, w) { if (w === "all" || !w) return [0, N]; return [Math.max(0, N - Number(w)), N]; }
export function freq(D, s, e) {
  const f = new Array(36).fill(0), b = new Array(13).fill(0);
  for (let i = s; i < e; i++) { const d = D[i]; for (let j = 2; j < 7; j++) f[d[j]]++; b[d[7]]++; b[d[8]]++; }
  return { f, b, n: e - s };
}
// 当前遗漏、平均遗漏（每次开出前隔了几期的平均）、最大遗漏（含当前这一段），都只看窗口内
export function omissionStats(D, s, e, zone) {
  const n = zone === "f" ? 35 : 12, last = new Array(n + 1).fill(s - 1), sumGap = new Array(n + 1).fill(0), cnt = new Array(n + 1).fill(0), maxGap = new Array(n + 1).fill(0);
  for (let i = s; i < e; i++) {
    const d = D[i], nums = zone === "f" ? [d[2], d[3], d[4], d[5], d[6]] : [d[7], d[8]];
    for (const x of nums) { const g = i - last[x] - 1; sumGap[x] += g; cnt[x]++; if (g > maxGap[x]) maxGap[x] = g; last[x] = i; }
  }
  const out = [];
  for (let x = 1; x <= n; x++) { const cur = e - 1 - last[x]; out[x] = { n: x, count: cnt[x], cur, avg: cnt[x] ? sumGap[x] / cnt[x] : null, max: Math.max(maxGap[x], cur) }; }
  return out;
}
// 某个号在窗口里每期开奖前的遗漏值
export function omissionSeries(D, s, e, zone, x) {
  let last = -1; const out = [];
  for (let i = 0; i < e; i++) {
    if (i >= s) out.push(last < 0 ? i : i - last - 1);
    const d = D[i], has = zone === "f" ? d.slice(2, 7).includes(x) : d[7] === x || d[8] === x;
    if (has) last = i;
  }
  return out;
}
export function pairMatrix(D, s, e, zone) {
  const n = zone === "f" ? 35 : 12, P = Array.from({ length: n + 1 }, () => new Array(n + 1).fill(0));
  for (let i = s; i < e; i++) { const a = zone === "f" ? fr(D[i]) : br(D[i]); for (let x = 0; x < a.length; x++) for (let y = x + 1; y < a.length; y++) { P[a[x]][a[y]]++; P[a[y]][a[x]]++; } }
  return P;
}
export function topTriples(D, s, e, k = 15) {
  const m = new Map();
  for (let i = s; i < e; i++) { const a = fr(D[i]); for (let x = 0; x < 5; x++) for (let y = x + 1; y < 5; y++) for (let z = y + 1; z < 5; z++) { const key = a[x] * 1296 + a[y] * 36 + a[z]; m.set(key, (m.get(key) || 0) + 1); } }
  return [...m].sort((p, q) => q[1] - p[1] || p[0] - q[0]).slice(0, k).map(([key, c]) => ({ t: [Math.floor(key / 1296), Math.floor(key / 36) % 36, key % 36], c }));
}
// 全部历史里前区完全相同的组合
export function repeatedCombos(D, e) {
  const m = new Map();
  for (let i = 0; i < e; i++) { const k = fr(D[i]).join(","); if (!m.has(k)) m.set(k, []); m.get(k).push(i); }
  return [...m.values()].filter((v) => v.length > 1);
}
// 每期和它之前所有期最多有几个前区号相同（窗口内各期）
const popc = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
export function maxOverlapDist(D, s, e) {
  const lo = new Int32Array(e), hi = new Int32Array(e);
  for (let i = 0; i < e; i++) for (const x of fr(D[i])) { if (x <= 31) lo[i] |= 1 << (x - 1); else hi[i] |= 1 << (x - 32); }
  const dist = [0, 0, 0, 0, 0, 0];
  for (let t = Math.max(1, s); t < e; t++) { let best = 0; for (let u = 0; u < t && best < 5; u++) { const c = popc(lo[t] & lo[u]) + popc(hi[t] & hi[u]); if (c > best) best = c; } dist[best]++; }
  return dist;
}
// 上一期开奖号在下一期又开出几个（"上期能不能预测下期"的检验）
export function repeatTest(D, s, e, zone) {
  const k = zone === "f" ? 5 : 2, dist = new Array(k + 1).fill(0), H = zone === "f" ? C.PF : C.PB[2];
  let n = 0, sum = 0;
  for (let i = Math.max(1, s); i < e; i++) {
    const a = zone === "f" ? fr(D[i]) : br(D[i]), p = zone === "f" ? fr(D[i - 1]) : br(D[i - 1]), r = a.filter((x) => p.includes(x)).length;
    dist[r]++; n++; sum += r;
  }
  const mean0 = zone === "f" ? 25 / 35 : 4 / 12, var0 = zone === "f" ? (5 * 5 * 30 * 30) / (35 * 35 * 34) : (2 * 2 * 10 * 10) / (144 * 11);
  const z = n ? (sum / n - mean0) / Math.sqrt(var0 / n) : 0;
  const obs = new Map(dist.map((c, j) => [j, c])), prob = new Map(H.map((p, j) => [j, p]));
  return { dist, n, mean: n ? sum / n : null, mean0, z, p: C.pTwo(z), gof: gof(obs, prob, [...prob.keys()]), theory: H };
}
export function acf(xs, maxLag) {
  const n = xs.length, m = xs.reduce((a, x) => a + x, 0) / n, d = xs.map((x) => x - m), den = d.reduce((a, x) => a + x * x, 0) || 1, r = [];
  for (let k = 1; k <= maxLag; k++) { let s = 0; for (let t = k; t < n; t++) s += d[t] * d[t - k]; r.push(s / den); }
  const Q = n * (n + 2) * r.reduce((a, rk, i) => a + (rk * rk) / (n - i - 1), 0);
  return { r, n, band: 1.96 / Math.sqrt(n), Q, p: chi2p(Q, maxLag) };
}
// 游程检验：高于/低于中位数的交替次数是否像随机
export function runsTest(xs) {
  const s = xs.slice().sort((a, b) => a - b), med = s[Math.floor(s.length / 2)], b = xs.filter((x) => x !== med).map((x) => x > med);
  const n1 = b.filter(Boolean).length, n2 = b.length - n1;
  if (!n1 || !n2) return null;
  let R = 1; for (let i = 1; i < b.length; i++) if (b[i] !== b[i - 1]) R++;
  const mu = (2 * n1 * n2) / (n1 + n2) + 1, v = (2 * n1 * n2 * (2 * n1 * n2 - n1 - n2)) / ((n1 + n2) ** 2 * (n1 + n2 - 1)), z = (R - mu) / Math.sqrt(v);
  return { R, mu, z, p: C.pTwo(z), med };
}
// 号码频率是否均匀（卡方；同一期号码不放回，统计量乘 (N-1)/(N-k) 校正）
export function freqUniform(counts, nDraws, zone) {
  const N = zone === "f" ? 35 : 12, k = zone === "f" ? 5 : 2, E = (nDraws * k) / N;
  let x2 = 0; for (let x = 1; x <= N; x++) x2 += (counts[x] - E) ** 2 / E;
  const adj = (x2 * (N - 1)) / (N - k);
  return { chi2: adj, df: N - 1, p: chi2p(adj, N - 1), E };
}
// 后区 66 种两两组合的出现次数
export function backPairs(D, s, e) {
  const m = new Map();
  for (let i = 1; i <= 12; i++) for (let j = i + 1; j <= 12; j++) m.set(`${i},${j}`, 0);
  for (let i = s; i < e; i++) { const k = `${D[i][7]},${D[i][8]}`; m.set(k, m.get(k) + 1); }
  const n = e - s, E = n / 66;
  let x2 = 0; for (const c of m.values()) x2 += (c - E) ** 2 / E;
  return { m, n, E, chi2: x2, df: 65, p: chi2p(x2, 65) };
}
// 窗口内频率最高的几个号当"热号"：只是描述，不是下期概率
export const hc = (D, end) => C.hotClasses(D, end);
