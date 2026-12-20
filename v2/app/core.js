// 大乐透选号器 V2 · 共享核心（浏览器和 Node 共用；纯函数，不碰页面）
// 约定：开奖记录 D[i] = [期号, 日期, 前1..前5, 后1, 后2]，按期号升序。
// 凡是要"历史"的函数都接收 (D, end)：只读 D[0..end-1]，绝不读 D[end] 及以后（泄漏检测会专门验证这一点）。
// 确定性：随机数只用整数哈希 + mulberry32；排序都有完整的平局规则；打分只做加法和乘法，
// 所以同样的输入在任何浏览器、任何机器上得到同样的号码。

export const CORE_VERSION = "2.0.0";
export const LAB_VERSION = "2.0.0";

// ---------------------------------------------------------------- 基础
export const pad2 = (n) => String(n).padStart(2, "0");
export function range1(n) { const a = []; for (let i = 1; i <= n; i++) a.push(i); return a; }
export function comb(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}
export const C35_5 = comb(35, 5); // 324632
export const C12_2 = comb(12, 2); // 66
// 任意一组 5 个前区号：中 k 个的概率；后区选 2 个或 3 个：开出的 2 个后区号里有 j 个在其中的概率
export const PF = [0, 1, 2, 3, 4, 5].map((k) => (comb(5, k) * comb(30, 5 - k)) / C35_5);
export const PB = {
  2: [0, 1, 2].map((j) => (comb(2, j) * comb(10, 2 - j)) / comb(12, 2)),
  3: [0, 1, 2].map((j) => (comb(2, j) * comb(10, 3 - j)) / comb(12, 3)),
};
// 公平开奖下命中个数的均值和方差（超几何分布）
export const H0 = {
  front: { mean: 25 / 35, var: 5 * (5 / 35) * (30 / 35) * (30 / 34) },
  back: { 2: { mean: 4 / 12, var: 2 * (2 / 12) * (10 / 12) * (10 / 11) }, 3: { mean: 6 / 12, var: 3 * (2 / 12) * (10 / 12) * (9 / 11) } },
};
export function pairsOf(b) {
  if (b.length <= 2) return [b];
  const out = [];
  for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) out.push([b[i], b[j]]);
  return out;
}
export const frontOf = (d) => [d[2], d[3], d[4], d[5], d[6]];
export const backOf = (d) => [d[7], d[8]];
export const fmtPick = (p) => `${p.f.map(pad2).join(" ")} + ${p.b.map(pad2).join(" ")}`;

// ---------------------------------------------------------------- 随机数（与 v1 相同）
export function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function seeded(key) { const seed = hash32(key); return { seed, key, rnd: mulberry32(seed) }; }
export function sample(n, k, rnd) {
  const a = [];
  while (a.length < k) { const v = 1 + Math.floor(rnd() * n); if (!a.includes(v)) a.push(v); }
  return a.sort((x, y) => x - y);
}
export function takeSome(arr, k, rnd) {
  const a = arr.slice(), out = [];
  while (out.length < k && a.length) out.push(a.splice(Math.floor(rnd() * a.length), 1)[0]);
  return out;
}
export function randomCombo(nb, rnd) { return { f: sample(35, 5, rnd), b: sample(12, nb, rnd) }; }

// ---------------------------------------------------------------- 日历与北京时间
export const WD = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
// 每周一、三、六开奖；期号每年从 001 开始。春节、国庆休市时实际日期会往后推：
// closed = 已知休市日期段 [[起, 止], …]（来自 v2/data/calendar.json，按官方公告手工填写），落在里面的日子跳过。
export function nextDraws(lastIssue, lastDate, n, closed) {
  const out = [];
  const [y, m, d] = lastDate.split("-").map(Number);
  let t = Date.UTC(y, m - 1, d), prevYY = lastIssue.slice(0, 2), seq = parseInt(lastIssue.slice(2), 10);
  while (out.length < n) {
    t += 86400000;
    const dt = new Date(t), wd = dt.getUTCDay();
    if (wd !== 1 && wd !== 3 && wd !== 6) continue;
    if (closed && closed.length) { const iso = dt.toISOString().slice(0, 10); if (closed.some((c) => iso >= c[0] && iso <= c[1])) continue; }
    const yy = String(dt.getUTCFullYear()).slice(2);
    seq = yy === prevYY ? seq + 1 : 1; prevYY = yy;
    out.push({ issue: yy + String(seq).padStart(3, "0"), date: dt.toISOString().slice(0, 10), wd });
  }
  return out;
}
export const BJ = 8 * 3600 * 1000;
export function isoBJ(ms) { return new Date(ms + BJ).toISOString().slice(0, 19) + "+08:00"; }
export function bjDate(ms) { return new Date(ms + BJ).toISOString().slice(0, 10); }
// 常规开奖时间 21:25、停售 20:00（北京时间）
export function drawUTC(dateISO) { const [y, m, d] = dateISO.split("-").map(Number); return Date.UTC(y, m - 1, d, 13, 25); }
export function closeUTC(dateISO) { const [y, m, d] = dateISO.split("-").map(Number); return Date.UTC(y, m - 1, d, 12, 0); }

// ---------------------------------------------------------------- 规则与结算
export function eraOf(eras, issue) {
  for (const e of eras) if (issue >= e.first && (e.last == null || issue <= e.last)) return e;
  return eras[eras.length - 1];
}
export function tierIndex(era, fh, bh) {
  for (let k = 0; k < era.tiers.length; k++) for (const m of era.tiers[k].match) if (m[0] === fh && m[1] === bh) return k;
  return -1;
}
export function fixedAmount(era, t, issue, prevPool) {
  if (t.kind !== "固定") return null;
  let amt = t.amount;
  if (t.amount_from) for (const k of Object.keys(t.amount_from).sort()) if (issue >= k) amt = t.amount_from[k];
  if (t.amount_high != null && prevPool != null && prevPool >= era.pool_threshold) amt = t.amount_high;
  return amt;
}
// 一注基本投注的奖金。固定奖按当时规则；浮动奖按当期实际单注奖金（没有算进这一注对奖金的摊薄）；
// 当期这个浮动奖级没人中时，单注奖金无从知道 → known=false，金额记 0 并单独统计。
export function betPrize(era, rec, prevPool, fh, bh) {
  const k = tierIndex(era, fh, bh);
  if (k < 0) return { k: -1, amount: 0, known: true, floating: false };
  const t = era.tiers[k];
  if (t.kind === "固定") return { k, amount: fixedAmount(era, t, rec.issue, prevPool), known: true, floating: false };
  const act = rec.tiers && rec.tiers[k];
  if (act && act[0] > 0 && act[1] > 0) return { k, amount: act[1], known: true, floating: true };
  return { k, amount: 0, known: false, floating: true };
}
// 结算一组号（5+2 一注；5+3 拆成 3 注）。rec = 完整开奖记录 {issue, f, b, tiers, pool...}
export function settlePick(eras, pick, rec, prevPool) {
  const era = eraOf(eras, rec.issue);
  const hitF = pick.f.filter((n) => rec.f.includes(n)), hitB = pick.b.filter((n) => rec.b.includes(n));
  const bets = pairsOf(pick.b).map((q) => {
    const bh = q.filter((n) => rec.b.includes(n)).length, p = betPrize(era, rec, prevPool, hitF.length, bh);
    return { b: q, bh, k: p.k, tier: p.k >= 0 ? era.tiers[p.k].name : null, amount: p.amount, known: p.known, floating: p.floating };
  });
  let prize = 0;
  for (const x of bets) prize += x.amount;
  return { fh: hitF.length, bh: hitB.length, hitF, hitB, bets, prize, cost: 2 * bets.length, unknown: bets.some((x) => !x.known), era: era.id };
}
// 公平开奖下，一期 5+2 / 5+3 的奖金期望与方差（按这一期的真实规则和金额）。floating=false 时只算固定奖级。
const BH_CONF = { 2: [[0], [1], [2]], 3: [[0, 0, 0], [1, 1, 0], [2, 1, 1]] };
export function periodExpect(eras, rec, prevPool, nb, floating) {
  const era = eraOf(eras, rec.issue);
  let m1 = 0, m2 = 0, pAny = 0, pUnknown = 0;
  for (let fh = 0; fh <= 5; fh++) for (let j = 0; j <= 2; j++) {
    const p = PF[fh] * PB[nb][j];
    let prize = 0, unknown = false;
    for (const bh of BH_CONF[nb][j]) {
      const x = betPrize(era, rec, prevPool, fh, bh);
      if (x.floating && !floating) continue;
      if (!x.known) { unknown = true; continue; }
      prize += x.amount;
    }
    m1 += p * prize; m2 += p * prize * prize;
    if (prize > 0) pAny += p;
    if (unknown) pUnknown += p;
  }
  return { mean: m1, var: m2 - m1 * m1, pAny, pUnknown };
}

// ---------------------------------------------------------------- 冷热（与 v1 相同）
export const HC_N = 30, HC_NAME = ["冷", "温", "热"];
// 用 end 之前最近 N 期：出现次数排名，次数相同比谁最近出过，再相同小号在前。前区 12/11/12，后区 4/4/4。2=热 1=温 0=冷
export function hotClasses(D, end, N = HC_N) {
  const s = Math.max(0, end - N), cf = new Array(36).fill(0), cb = new Array(13).fill(0), lf = new Array(36).fill(-1), lb = new Array(13).fill(-1);
  for (let i = s; i < end; i++) {
    const d = D[i];
    for (let j = 2; j < 7; j++) { cf[d[j]]++; lf[d[j]] = i; }
    for (let j = 7; j < 9; j++) { cb[d[j]]++; lb[d[j]] = i; }
  }
  const order = (n, c, l) => range1(n).sort((x, y) => (c[y] - c[x]) || (l[y] - l[x]) || (x - y));
  const rf = order(35, cf, lf), rb = order(12, cb, lb), f = new Array(36).fill(0), b = new Array(13).fill(0);
  rf.forEach((v, i) => { f[v] = i < 12 ? 2 : i < 23 ? 1 : 0; });
  rb.forEach((v, i) => { b[v] = i < 4 ? 2 : i < 8 ? 1 : 0; });
  return { f, b, cf, cb, lf, lb, rf, rb, n: end - s };
}
export function hcCount(arr, cls) { const c = [0, 0, 0]; for (const v of arr) c[cls[v]]++; return c; }

// ---------------------------------------------------------------- 撞号模型（对数线性；模型参数由 pipeline 按年份滚动训练）
export const CROWD_FEATS = ["n_consec", "run3", "span_le10", "all_le12", "all_le31", "ap4", "tail_pairs", "same_end3", "sym_pairs",
  "col7_ge3", "row7_ge4", "b_consec", "b_tail_same", "rep_last", "b_rep_last", "hot_n"];
export const CROWD_FEAT_NAMES = {
  n_consec: "连号（每一对）", run3: "三个以上连号", span_le10: "五个号挤在 10 以内", all_le12: "五个号全在 1–12", all_le31: "五个号全在 1–31（生日范围）",
  ap4: "四个以上等差", tail_pairs: "同尾号（每一对）", same_end3: "三个以上同尾", sym_pairs: "对称号（两数之和为 36，每一对）",
  col7_ge3: "投注单同一列三个以上（按 7 列推测）", row7_ge4: "投注单同一行四个以上（按 7 列推测）", b_consec: "后区连号", b_tail_same: "后区同尾",
  rep_last: "跟上期前区重复（每个）", b_rep_last: "跟上期后区重复（每个）", hot_n: "近 30 期热号（每个）",
};
function isAP(a) { const d = a[1] - a[0]; if (d < 2) return false; for (let i = 2; i < a.length; i++) if (a[i] - a[i - 1] !== d) return false; return true; }
// 只依赖前区的特征（f 升序）；ctx = 上期号码和热号（来自 end 之前的历史）
export function frontFeatures(f, ctx) {
  let n_consec = 0, run = 1, best = 1;
  for (let i = 0; i < 4; i++) { if (f[i + 1] - f[i] === 1) { n_consec++; run++; if (run > best) best = run; } else run = 1; }
  let ap4 = isAP(f) ? 1 : 0;
  for (let skip = 0; skip < 5 && !ap4; skip++) { const a = []; for (let i = 0; i < 5; i++) if (i !== skip) a.push(f[i]); if (isAP(a)) ap4 = 1; }
  const tails = new Array(10).fill(0), col = new Array(7).fill(0), row = new Array(5).fill(0);
  for (const n of f) { tails[n % 10]++; col[(n - 1) % 7]++; row[Math.floor((n - 1) / 7)]++; }
  let tail_pairs = 0, maxTail = 0;
  for (const c of tails) { tail_pairs += (c * (c - 1)) / 2; if (c > maxTail) maxTail = c; }
  let sym_pairs = 0;
  for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) if (f[i] + f[j] === 36) sym_pairs++;
  let rep_last = 0, hot_n = 0;
  if (ctx) for (const n of f) { if (ctx.prevF[n]) rep_last++; if (ctx.hot[n]) hot_n++; }
  // ap5 只给旧版模型（v1-recipe）用：5 个号整体等差（公差 >= 2）
  return { n_consec, run3: best >= 3 ? 1 : 0, span_le10: f[4] - f[0] <= 10 ? 1 : 0, all_le12: f[4] <= 12 ? 1 : 0, all_le31: f[4] <= 31 ? 1 : 0,
    ap4, tail_pairs, same_end3: maxTail >= 3 ? 1 : 0, sym_pairs, col7_ge3: Math.max(...col) >= 3 ? 1 : 0, row7_ge4: Math.max(...row) >= 4 ? 1 : 0, rep_last, hot_n, ap5: isAP(f) ? 1 : 0 };
}
export function backFeatures(b, ctx) {
  let b_rep_last = 0;
  if (ctx) for (const n of b) if (ctx.prevB[n]) b_rep_last++;
  return { b_consec: b[1] - b[0] === 1 ? 1 : 0, b_tail_same: b[0] % 10 === b[1] % 10 ? 1 : 0, b_rep_last };
}
export function crowdFeatures(f, b, ctx) { return Object.assign(frontFeatures(f, ctx), backFeatures(b, ctx)); }
export function crowdContext(D, end) {
  const prevF = new Uint8Array(36), prevB = new Uint8Array(13), hot = new Uint8Array(36);
  if (end > 0) {
    const d = D[end - 1];
    for (let j = 2; j < 7; j++) prevF[d[j]] = 1;
    prevB[d[7]] = 1; prevB[d[8]] = 1;
    const hc = hotClasses(D, end);
    for (let n = 1; n <= 35; n++) if (hc.f[n] === 2) hot[n] = 1;
  }
  return { prevF, prevB, hot };
}
const BACK_KEYS = new Set(["b_consec", "b_tail_same", "b_rep_last"]);
// 单注（5+2）打分：截距 + 年份水平 + 前区系数 + 后区系数 + 形状特征（按 model.features 的顺序）
export function crowdScore(model, f, b, ctx) {
  let s = model.intercept + model.level_last_year;
  for (const n of f) s += model.front[n - 1];
  for (const n of b) s += model.back[n - 1];
  const x = crowdFeatures(f, b, ctx);
  for (const k of model.features) s += (model.pattern[k] || 0) * x[k];
  return s;
}
// 快速打分器：前区部分逐组算，后区 66 种两两组合预先算好。5+3 的分数 = 前区部分 + 三注后区部分的平均（几何平均）。
export function makeScorer(model, ctx) {
  if (!model) return null;
  const fKeys = model.features.filter((k) => !BACK_KEYS.has(k)), bKeys = model.features.filter((k) => BACK_KEYS.has(k));
  const bt = new Float64Array(13 * 13);
  for (let i = 1; i <= 12; i++) for (let j = i + 1; j <= 12; j++) {
    const x = backFeatures([i, j], ctx);
    let s = model.back[i - 1] + model.back[j - 1];
    for (const k of bKeys) s += (model.pattern[k] || 0) * x[k];
    bt[i * 13 + j] = s; bt[j * 13 + i] = s;
  }
  const base = model.intercept + model.level_last_year;
  const front = (f) => {
    let s = base;
    for (const n of f) s += model.front[n - 1];
    const x = frontFeatures(f, ctx);
    for (const k of fKeys) s += (model.pattern[k] || 0) * x[k];
    return s;
  };
  const backPart = (b) => {
    if (b.length === 2) return bt[b[0] * 13 + b[1]];
    let s = 0, n = 0;
    for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) { s += bt[b[i] * 13 + b[j]]; n++; }
    return s / n;
  };
  return { model, ctx, front, backPart, combo: (f, b) => front(f) + backPart(b), version: model.version };
}
// 随机组合的打分分布（固定种子），用来算"比多少随机组合更少人买"和"最少人买的四分之一"的门槛
export function crowdDist(scorer, nb, n = 4000) {
  const rnd = mulberry32(20260101 + nb), a = new Float64Array(n);
  for (let i = 0; i < n; i++) { const c = randomCombo(nb, rnd); a[i] = scorer.combo(c.f, c.b); }
  a.sort();
  return a;
}
export function pctBelow(dist, v) { let lo = 0, hi = dist.length; while (lo < hi) { const m = (lo + hi) >> 1; if (dist[m] < v) lo = m + 1; else hi = m; } return lo / dist.length; }
export const q25 = (dist) => dist[Math.floor(dist.length * 0.25)];
export const median = (dist) => dist[Math.floor(dist.length * 0.5)];
// 显示用的撞号指数：1.0 = 随机组合的中位数。只用于显示，选号只比较分数本身。
export function crowdIndexOf(scorer, dist, f, b) { return Math.exp(scorer.combo(f, b) - median(dist)); }
export function crowdLevel(pc) {
  if (pc < 0.15) return ["很少人买", "good"]; if (pc < 0.4) return ["偏少", "good"]; if (pc < 0.6) return ["一般", ""];
  if (pc < 0.85) return ["偏多", "warn"]; return ["很多人买", "bad"];
}
export function lowCrowdPick(scorer, dist, nb, rnd, tries = 3000) {
  if (!scorer) return randomCombo(nb, rnd);
  const thr = q25(dist);
  for (let i = 0; i < tries; i++) { const c = randomCombo(nb, rnd); if (scorer.combo(c.f, c.b) <= thr) return c; }
  return randomCombo(nb, rnd);
}

// ---------------------------------------------------------------- 号码排名（各策略共用）
function countIn(D, end, w, zone) {
  const n = zone === "f" ? 35 : 12, c = new Array(n + 1).fill(0), last = new Array(n + 1).fill(-1), s = w == null ? 0 : Math.max(0, end - w);
  for (let i = s; i < end; i++) { const d = D[i]; if (zone === "f") for (let j = 2; j < 7; j++) { c[d[j]]++; last[d[j]] = i; } else { c[d[7]]++; c[d[8]]++; last[d[7]] = i; last[d[8]] = i; } }
  return { c, last, n };
}
export function omissions(D, end, zone) {
  const n = zone === "f" ? 35 : 12, om = new Array(n + 1).fill(end); // 从没出现过 = end（比任何真实遗漏都长）
  const seen = new Uint8Array(n + 1);
  let left = n;
  for (let i = end - 1; i >= 0 && left > 0; i--) {
    const d = D[i], nums = zone === "f" ? [d[2], d[3], d[4], d[5], d[6]] : [d[7], d[8]];
    for (const x of nums) if (!seen[x]) { seen[x] = 1; om[x] = end - 1 - i; left--; }
  }
  return om;
}
export function rankHot(D, end, zone, w = 30) { const { c, last, n } = countIn(D, end, w, zone); return range1(n).sort((x, y) => (c[y] - c[x]) || (last[y] - last[x]) || (x - y)); }
export function rankCold(D, end, zone, w = 30) { const { c, last, n } = countIn(D, end, w, zone); return range1(n).sort((x, y) => (c[x] - c[y]) || (last[x] - last[y]) || (x - y)); }
export function rankOmission(D, end, zone) { const om = omissions(D, end, zone), n = zone === "f" ? 35 : 12; return range1(n).sort((x, y) => (om[y] - om[x]) || (x - y)); }
export function rankFreqAll(D, end, zone) { const { c, n } = countIn(D, end, null, zone); return range1(n).sort((x, y) => (c[y] - c[x]) || (x - y)); }

// ---------------------------------------------------------------- M14 多特征统计模型（逐号逻辑回归；权重由 pipeline 训练）
export const M14_FEATS = ["c10", "c30", "c100", "omit", "last1", "last2", "nbr", "tail"];
export const M14_FEAT_NAMES = { c10: "近 10 期频率", c30: "近 30 期频率", c100: "近 100 期频率", omit: "当前遗漏（封顶 60）", last1: "上期开出", last2: "上上期开出", nbr: "是上期号码的邻号", tail: "与上期号码同尾" };
export function numberFeatures(D, end, zone) {
  const n = zone === "f" ? 35 : 12, X = new Float64Array((n + 1) * 8);
  const nums = (d) => (zone === "f" ? [d[2], d[3], d[4], d[5], d[6]] : [d[7], d[8]]);
  const c10 = new Array(n + 1).fill(0), c30 = new Array(n + 1).fill(0), c100 = new Array(n + 1).fill(0);
  for (let i = Math.max(0, end - 100); i < end; i++) {
    const age = end - 1 - i;
    for (const x of nums(D[i])) { c100[x]++; if (age < 30) c30[x]++; if (age < 10) c10[x]++; }
  }
  const om = omissions(D, end, zone);
  const l1 = new Uint8Array(n + 2), l2 = new Uint8Array(n + 2);
  if (end >= 1) for (const x of nums(D[end - 1])) l1[x] = 1;
  if (end >= 2) for (const x of nums(D[end - 2])) l2[x] = 1;
  const tailsLast = new Uint8Array(10);
  if (end >= 1) for (const x of nums(D[end - 1])) tailsLast[x % 10]++;
  for (let x = 1; x <= n; x++) {
    const o = x * 8;
    X[o] = c10[x] / 10; X[o + 1] = c30[x] / 30; X[o + 2] = c100[x] / 100; X[o + 3] = Math.min(om[x], 60) / 60;
    X[o + 4] = l1[x]; X[o + 5] = l2[x]; X[o + 6] = (x > 1 && l1[x - 1]) || (x < n && l1[x + 1]) ? 1 : 0;
    X[o + 7] = tailsLast[x % 10] - l1[x] > 0 ? 1 : 0;
  }
  return X;
}
// w = [截距, 8 个系数]
export function m14Scores(w, D, end, zone) {
  const n = zone === "f" ? 35 : 12, X = numberFeatures(D, end, zone), s = new Float64Array(n + 1);
  for (let x = 1; x <= n; x++) { let v = w[0]; for (let k = 0; k < 8; k++) v += w[k + 1] * X[x * 8 + k]; s[x] = v; }
  return s;
}
export function rankByScore(s, n) { return range1(n).sort((x, y) => (s[y] - s[x]) || (x - y)); }

// ---------------------------------------------------------------- 按上期推算（v1 的五种推法 + 纯随机、少撞号、多特征）
export const DERIVE = {
  hot: { name: "冷热对照", lab: "M04", desc: "把上期开奖号和你上期的号按冷热号比一比，下一期照上期开奖号的冷热结构来配。号码每期全部重新挑，上期用过的不再用，尽量挑少人买的。" },
  keep: { name: "留中换错", lab: "M06", desc: "上期中了的号留下，没中的换掉；补进来的号尽量挑少人买的。" },
  avoid: { name: "避开上期", lab: "M07", desc: "上期开出的号和你上期买的号都不要，全部换新，尽量挑少人买的。" },
  follow: { name: "跟随上期", lab: "M08", desc: "带上上期开出的 2 个前区号和 1 个后区号，其余换新，尽量挑少人买的。" },
  stay: { name: "守号", lab: "M09", desc: "和你上期买的号一模一样，一个不换。" },
  rand: { name: "纯随机", lab: "M01", desc: "完全随机抽一组（种子由上期开奖号和你上期的号决定，同样的输入得到同样的号）。" },
  low: { name: "少撞号", lab: "M10", desc: "随机抽，只要撞号指数落在最少人买的四分之一里的那种。" },
  multi: { name: "多特征组合实验", lab: "M14", desc: "多特征统计模型（逐号逻辑回归）给每个号打分，取分数最高的。这是实验，历史成绩看策略排行里的 M14。" },
};
// W = 上期开奖 {f,b}，M = 上期的号 {f,b(2 或 3)}，nb = 要几个后区号；
// env = { hc: {pre, cur}（rule=hot 用），scorer, dist: {2:…, 3:…}, m14: {f: 分数, b: 分数} }
export function derivePick(rule, W, M, nb, env) {
  const asc = (x, y) => x - y;
  if (rule === "stay" && M.b.length === nb) return { f: M.f.slice().sort(asc), b: M.b.slice().sort(asc) };
  const key = `derive2:${rule}:${W.f.join(",")}|${W.b.join(",")}|${M.f.join(",")}|${M.b.join(",")}|${nb}`;
  const rnd = mulberry32(hash32(key));
  const scorer = env.scorer, dist = env.dist ? env.dist[nb] : null;
  if (rule === "rand") return randomCombo(nb, rnd);
  if (rule === "low") return lowCrowdPick(scorer, dist, nb, rnd);
  if (rule === "multi") {
    const f = rankByScore(env.m14.f, 35).slice(0, 5).sort(asc), b = rankByScore(env.m14.b, 12).slice(0, nb).sort(asc);
    return { f, b };
  }
  const all35 = range1(35), all12 = range1(12), hc = env.hc;
  const tf = rule === "hot" ? hcCount(W.f, hc.pre.f) : null, tb = rule === "hot" ? hcCount(W.b, hc.pre.b) : null;
  const cand = () => {
    if (rule === "hot") {
      const f = [], b = [];
      for (let k = 0; k < 3; k++) {
        f.push(...takeSome(all35.filter((n) => hc.cur.f[n] === k && !M.f.includes(n)), tf[k], rnd));
        let pb = all12.filter((n) => hc.cur.b[n] === k && !M.b.includes(n));
        if (pb.length < tb[k]) pb = all12.filter((n) => hc.cur.b[n] === k);
        b.push(...takeSome(pb, tb[k], rnd));
      }
      if (nb === 3) { let rest = all12.filter((n) => !b.includes(n) && !M.b.includes(n)); if (!rest.length) rest = all12.filter((n) => !b.includes(n)); b.push(...takeSome(rest, 1, rnd)); }
      return { f: f.sort(asc), b: b.sort(asc) };
    }
    let kf = [], kb = [], pf, pb;
    if (rule === "keep") { kf = M.f.filter((n) => W.f.includes(n)); kb = M.b.filter((n) => W.b.includes(n)); pf = all35.filter((n) => !M.f.includes(n)); pb = all12.filter((n) => !M.b.includes(n)); }
    else if (rule === "avoid") { pf = all35.filter((n) => !W.f.includes(n) && !M.f.includes(n)); pb = all12.filter((n) => !W.b.includes(n) && !M.b.includes(n)); }
    else if (rule === "follow") { kf = takeSome(W.f, 2, rnd); kb = takeSome(W.b, 1, rnd); pf = all35.filter((n) => !W.f.includes(n)); pb = all12.filter((n) => !W.b.includes(n)); }
    else { kf = M.f.slice(); kb = M.b.slice(); pf = all35.filter((n) => !M.f.includes(n)); pb = all12.filter((n) => !M.b.includes(n)); }
    if (kb.length > nb) kb = takeSome(kb, nb, rnd);
    return { f: kf.concat(takeSome(pf, 5 - kf.length, rnd)).sort(asc), b: kb.concat(takeSome(pb, nb - kb.length, rnd)).sort(asc) };
  };
  if (!scorer) return cand();
  // 规则允许的组合里，取第一个落在"最少人买的四分之一"的；60 个都不满足就取其中最少人买的
  const thr = q25(dist);
  let best = null, bestS = Infinity;
  for (let i = 0; i < 60; i++) { const c = cand(), s = scorer.combo(c.f, c.b); if (s <= thr) return c; if (s < bestS) { best = c; bestS = s; } }
  return best;
}

// ---------------------------------------------------------------- 策略实验室 M01–M15
export const LAB = [
  { id: "M01", name: "纯随机基准", group: "基准", desc: "每期随机抽一组，种子由期号和策略版本决定，结果可复现。所有策略都拿它和理论概率比。" },
  { id: "M02", name: "热号策略", group: "频率", desc: "最近 30 期出现次数最多的 5 个前区号、最多的后区号（次数一样比谁最近出过）。" },
  { id: "M03", name: "冷号策略", group: "频率", desc: "最近 30 期出现次数最少的 5 个前区号、最少的后区号（次数一样比谁更久没出）。" },
  { id: "M04", name: "冷热对照", group: "上期推算", desc: "旧版默认推法：照上期开奖号在开出之前的冷热结构（几个热、几个温、几个冷）重新配一组，上期用过的号不再用，尽量挑少人买的。上期的号用这个策略自己上一期的号。" },
  { id: "M05", name: "遗漏策略", group: "频率", desc: "当前遗漏期数最长（最久没开出）的 5 个前区号和后区号。" },
  { id: "M06", name: "留中换错", group: "上期推算", desc: "这个策略自己上一期的号里，中了的留下，没中的换掉，补进的号尽量挑少人买的。" },
  { id: "M07", name: "避开上期", group: "上期推算", desc: "上期开出的号和自己上一期的号都不要，全部换新，尽量挑少人买的。" },
  { id: "M08", name: "跟随上期", group: "上期推算", desc: "带上上期开出的 2 个前区号和 1 个后区号，其余换新，尽量挑少人买的。" },
  { id: "M09", name: "固定守号", group: "上期推算", desc: "用固定种子随机抽一组，以后每期都买这一组，一个不换。" },
  { id: "M10", name: "少撞号策略", group: "撞号", desc: "随机抽，只要撞号指数落在最少人买的四分之一里的。撞号模型按年份滚动训练，只用当年以前的数据。" },
  { id: "M11", name: "和值结构", group: "形态", desc: "前区和值、前区跨度、后区和值都落在最近 200 期的中间一半（25%–75% 分位）的随机组合。" },
  { id: "M12", name: "分区均衡", group: "形态", desc: "前区三个区（1–12、13–24、25–35）各几个号、后区大小号（1–6 小、7–12 大）各几个，和最近 200 期最常见的分布一样的随机组合。" },
  { id: "M13", name: "历史组合频率", group: "频率", desc: "按全部历史里两个号同期开出的次数，从次数最多的一对号开始，每次加进和已选号同期开出次数总和最多的号，凑满 5 个（后区同理）。" },
  { id: "M14", name: "多特征统计模型", group: "模型", desc: "逐号逻辑回归：每个号用 8 个特征（近 10/30/100 期频率、遗漏、上期/上上期是否开出、是否上期号码的邻号、是否与上期号码同尾）估计下期开出的可能，每 100 期只用之前的数据重新训练一次，取分数最高的号。" },
  { id: "M15", name: "多模型集成", group: "模型", desc: "把热号、冷号、遗漏、全历史频率、多特征模型五种排名按名次相加（Borda 计数），取总名次最靠前的号。" },
];
export const LAB_IDS = LAB.map((x) => x.id);
export const CHAIN = { M04: "hot", M06: "keep", M07: "avoid", M08: "follow" };

function quantRange(vals) {
  const s = vals.slice().sort((x, y) => x - y), n = s.length;
  return [s[Math.floor(0.25 * (n - 1))], s[Math.ceil(0.75 * (n - 1))]];
}
function zonePattern(f) { let a = 0, b = 0, c = 0; for (const n of f) { if (n <= 12) a++; else if (n <= 24) b++; else c++; } return `${a}-${b}-${c}`; }
function modeOf(list) {
  const cnt = new Map();
  for (const x of list) cnt.set(x, (cnt.get(x) || 0) + 1);
  return [...cnt.entries()].sort((p, q) => (q[1] - p[1]) || (p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : 0))[0][0];
}
function pairGreedy(D, end, zone, k) {
  const n = zone === "f" ? 35 : 12, P = new Int32Array((n + 1) * (n + 1));
  for (let i = 0; i < end; i++) {
    const d = D[i], a = zone === "f" ? [d[2], d[3], d[4], d[5], d[6]] : [d[7], d[8]];
    for (let x = 0; x < a.length; x++) for (let y = x + 1; y < a.length; y++) { P[a[x] * (n + 1) + a[y]]++; P[a[y] * (n + 1) + a[x]]++; }
  }
  let bx = 1, by = 2, bc = -1;
  for (let x = 1; x <= n; x++) for (let y = x + 1; y <= n; y++) { const c = P[x * (n + 1) + y]; if (c > bc) { bc = c; bx = x; by = y; } }
  const chosen = [bx, by];
  while (chosen.length < k) {
    let best = -1, bs = -1;
    for (let c = 1; c <= n; c++) { if (chosen.includes(c)) continue; let s = 0; for (const x of chosen) s += P[x * (n + 1) + c]; if (s > bs) { bs = s; best = c; } }
    chosen.push(best);
  }
  return chosen.sort((x, y) => x - y);
}
function borda(rankings, n) {
  const pts = new Array(n + 1).fill(0);
  for (const r of rankings) r.forEach((x, i) => { pts[x] += i; });
  return range1(n).sort((x, y) => (pts[x] - pts[y]) || (x - y));
}
// 实验室选号。env = { issue, nb, scorer, dist, prev（链式策略：这个策略上一期的号）, m14: {f, b}, seedTag }
// 返回 { f, b, seedKey, seed }。只读 D[0..end-1]。
export function labPick(id, D, end, env) {
  const nb = env.nb, asc = (x, y) => x - y, tag = env.seedTag ? `|${env.seedTag}` : "";
  const sd = (k) => seeded(`${id}|${k}|${nb}|${LAB_VERSION}${tag}`);
  const top = (r, k) => r.slice(0, k).sort(asc);
  if (id === "M01") { const s = sd(env.issue); return Object.assign(randomCombo(nb, s.rnd), { seedKey: s.key, seed: s.seed }); }
  if (id === "M02") return { f: top(rankHot(D, end, "f"), 5), b: top(rankHot(D, end, "b"), nb) };
  if (id === "M03") return { f: top(rankCold(D, end, "f"), 5), b: top(rankCold(D, end, "b"), nb) };
  if (id === "M05") return { f: top(rankOmission(D, end, "f"), 5), b: top(rankOmission(D, end, "b"), nb) };
  if (id === "M09") { const s = sd("fixed"); return Object.assign(randomCombo(nb, s.rnd), { seedKey: s.key, seed: s.seed }); }
  if (id === "M10") { const s = sd(env.issue); return Object.assign(lowCrowdPick(env.scorer, env.dist, nb, s.rnd), { seedKey: s.key, seed: s.seed }); }
  if (id === "M11") {
    const s = sd(env.issue), from = Math.max(0, end - 200), sums = [], spans = [], bsums = [];
    for (let i = from; i < end; i++) { const d = D[i]; sums.push(d[2] + d[3] + d[4] + d[5] + d[6]); spans.push(d[6] - d[2]); bsums.push(d[7] + d[8]); }
    if (!sums.length) return Object.assign(randomCombo(nb, s.rnd), { seedKey: s.key, seed: s.seed });
    const [s1, s2] = quantRange(sums), [p1, p2] = quantRange(spans), [b1, b2] = quantRange(bsums);
    let c = null;
    for (let i = 0; i < 5000; i++) {
      c = randomCombo(nb, s.rnd);
      const sum = c.f.reduce((a, x) => a + x, 0), span = c.f[4] - c.f[0], bs = nb === 2 ? c.b[0] + c.b[1] : ((c.b[0] + c.b[1] + c.b[2]) * 2) / 3;
      if (sum >= s1 && sum <= s2 && span >= p1 && span <= p2 && bs >= b1 && bs <= b2) break;
    }
    return Object.assign(c, { seedKey: s.key, seed: s.seed });
  }
  if (id === "M12") {
    const s = sd(env.issue), from = Math.max(0, end - 200), zp = [], bp = [];
    for (let i = from; i < end; i++) { const d = D[i]; zp.push(zonePattern([d[2], d[3], d[4], d[5], d[6]])); bp.push((d[7] <= 6 ? 1 : 0) + (d[8] <= 6 ? 1 : 0)); }
    if (!zp.length) return Object.assign(randomCombo(nb, s.rnd), { seedKey: s.key, seed: s.seed });
    const zt = modeOf(zp), bt = modeOf(bp);
    const okB = (b) => { const sm = b.filter((x) => x <= 6).length; if (nb === 2) return sm === bt; return bt === 0 ? sm === 0 : bt === 2 ? sm === 3 : sm === 1 || sm === 2; };
    let c = null;
    for (let i = 0; i < 5000; i++) { c = randomCombo(nb, s.rnd); if (zonePattern(c.f) === zt && okB(c.b)) break; }
    return Object.assign(c, { seedKey: s.key, seed: s.seed });
  }
  if (id === "M13") return { f: pairGreedy(D, end, "f", 5), b: pairGreedy(D, end, "b", nb) };
  if (id === "M14") return { f: top(rankByScore(env.m14.f, 35), 5), b: top(rankByScore(env.m14.b, 12), nb) };
  if (id === "M15") {
    const rf = borda([rankHot(D, end, "f"), rankCold(D, end, "f"), rankOmission(D, end, "f"), rankFreqAll(D, end, "f"), rankByScore(env.m14.f, 35)], 35);
    const rb = borda([rankHot(D, end, "b"), rankCold(D, end, "b"), rankOmission(D, end, "b"), rankFreqAll(D, end, "b"), rankByScore(env.m14.b, 12)], 12);
    return { f: top(rf, 5), b: top(rb, nb) };
  }
  if (CHAIN[id]) {
    const prev = env.prev || (() => { const s = seeded(`init|${id}|${nb}|${LAB_VERSION}`); return randomCombo(nb, s.rnd); })();
    const W = { f: frontOf(D[end - 1]), b: backOf(D[end - 1]) };
    const p = derivePick(CHAIN[id], W, prev, nb, { hc: { pre: hotClasses(D, end - 1), cur: hotClasses(D, end) }, scorer: env.scorer, dist: { [nb]: env.dist } });
    return { f: p.f, b: p.b, seedKey: `derive2:${CHAIN[id]}:${W.f.join(",")}|${W.b.join(",")}|${prev.f.join(",")}|${prev.b.join(",")}|${nb}`, seed: hash32(`derive2:${CHAIN[id]}:${W.f.join(",")}|${W.b.join(",")}|${prev.f.join(",")}|${prev.b.join(",")}|${nb}`) };
  }
  throw new Error("未知策略 " + id);
}

// ---------------------------------------------------------------- 统计检验小工具
export function normCdf(z) {
  // Abramowitz-Stegun 7.1.26 的 erf 近似，误差 < 1.5e-7
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
export const pTwo = (z) => 2 * (1 - normCdf(Math.abs(z)));
export function holm(ps) {
  const idx = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]), m = ps.length, out = new Array(m);
  let run = 0;
  idx.forEach(([p, i], r) => { run = Math.max(run, Math.min(1, (m - r) * p)); out[i] = run; });
  return out;
}
export function wilson(k, n) {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + (z * z) / n, c = (p + (z * z) / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [c - h, c + h];
}

// ---------------------------------------------------------------- 号码输入
export function validPick(p) {
  return !!p && Array.isArray(p.f) && Array.isArray(p.b) && p.f.length === 5 && (p.b.length === 2 || p.b.length === 3) && new Set(p.f).size === 5 && new Set(p.b).size === p.b.length &&
    p.f.every((n) => Number.isInteger(n) && n >= 1 && n <= 35) && p.b.every((n) => Number.isInteger(n) && n >= 1 && n <= 12);
}
// 接受 "01 26 31 34 35 + 02 03 08"（分隔符随意），或两位一个号连写
export function parsePick(text, backMin, backMax) {
  let nums = String(text).match(/\d+/g) || [];
  if (nums.length === 1 && nums[0].length % 2 === 0) nums = nums[0].match(/\d\d/g);
  nums = nums.map(Number);
  if (nums.length < 5 + backMin || nums.length > 5 + backMax) return null;
  const pk = { f: nums.slice(0, 5).sort((x, y) => x - y), b: nums.slice(5).sort((x, y) => x - y) };
  return validPick(pk) ? pk : null;
}
