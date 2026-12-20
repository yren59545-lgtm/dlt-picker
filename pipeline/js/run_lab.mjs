// 全部策略的 walk-forward 回测，写出 v2/data/backtest/summary.json 和逐期历史模拟号码。
// 用法：node pipeline/js/run_lab.mjs
//
// 显著性：
//   前区、后区命中均值：命中个数有界，期数 2000 多，用正态近似（超几何分布的精确均值、方差）。
//   奖金：一笔罕见的大额固定奖（例如 3000、10000 元）就能让正态近似给出极小的 p 值，所以奖金不用正态近似，
//   改用蒙特卡洛：按每一期真实的规则和金额，从理论分布里把"任意一组号的命中情况"抽 2 万遍，得到总奖金的零分布。
//   公平开奖下任何一组号的命中分布都一样，所以同一玩法的所有策略共用一个零分布。
//   多重检验：每个策略 × 玩法 3 个检验（前区、后区、固定奖奖金），一共 90 个，Holm 校正。
import fs from "node:fs";
import path from "node:path";
import { loadData, runLab, summarize, DATA } from "./lab.mjs";
import * as C from "../../v2/app/core.js";

const t0 = Date.now();
const data = loadData();
const D = data.D, full = data.full;
const FROM = "2010-01-01", SPLIT = "2013-08-26", SIMS = 20000;
const r = runLab(data, { from: FROM, keepPicks: true });
const T = r.issues.length;

// ---------- 零分布（蒙特卡洛）
const BH_CONF = { 2: [[0], [1], [2]], 3: [[0, 0, 0], [1, 1, 0], [2, 1, 1]] };
function nullDist(nb) {
  // 每期：18 种 (前区中 fh, 后区中 j) 的概率（各期相同）和奖金（各期按当期规则、金额）
  const probs = [], cfg = [];
  for (let fh = 0; fh <= 5; fh++) for (let j = 0; j <= 2; j++) { probs.push(C.PF[fh] * C.PB[nb][j]); cfg.push([fh, j]); }
  const order = probs.map((p, i) => i).sort((a, b) => probs[b] - probs[a]);
  const cum = new Float64Array(18); let s = 0;
  order.forEach((i, k) => { s += probs[i]; cum[k] = s; });
  cum[17] = 1;
  const fixedT = new Float64Array(T * 18), allT = new Float64Array(T * 18);
  for (let t = 0; t < T; t++) {
    const idx = r.start + t, rec = full[idx], prevPool = idx > 0 ? full[idx - 1].pool : null, era = C.eraOf(data.eras, rec.issue);
    order.forEach((i, k) => {
      const [fh, j] = cfg[i];
      let pf = 0, pa = 0;
      for (const bh of BH_CONF[nb][j]) { const x = C.betPrize(era, rec, prevPool, fh, bh); if (!x.floating) pf += x.amount; pa += x.amount; }
      fixedT[t * 18 + k] = pf; allT[t * 18 + k] = pa;
    });
  }
  const rnd = C.mulberry32(20261220 + nb), simF = new Float64Array(SIMS), simA = new Float64Array(SIMS);
  for (let s2 = 0; s2 < SIMS; s2++) {
    let f = 0, a = 0;
    for (let t = 0; t < T; t++) {
      const u = rnd();
      let k = 0; while (cum[k] < u) k++;
      f += fixedT[t * 18 + k]; a += allT[t * 18 + k];
    }
    simF[s2] = f; simA[s2] = a;
  }
  simF.sort(); simA.sort();
  return { simF, simA, cost: T * 2 * (nb === 3 ? 3 : 1) };
}
function mcP(sorted, x) {
  // 双侧：2 × min(上尾, 下尾)，各尾都加 1（避免 p = 0）
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < x) lo = m + 1; else hi = m; }
  const below = lo; // < x 的个数
  let lo2 = 0, hi2 = sorted.length;
  while (lo2 < hi2) { const m = (lo2 + hi2) >> 1; if (sorted[m] <= x) lo2 = m + 1; else hi2 = m; }
  const atMost = lo2, atLeast = sorted.length - below;
  const upper = (1 + atLeast) / (sorted.length + 1), lower = (1 + atMost) / (sorted.length + 1);
  return { two: Math.min(1, 2 * Math.min(upper, lower)), upper, lower };
}
const q = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
const NULL = { 3: nullDist(3), 2: nullDist(2) };

const strategies = [];
const tests = [];
for (const s of C.LAB) for (const nb of [3, 2]) {
  const key = `${s.id}_${nb}`, st = summarize(r.acc[key], nb);
  const rows = r.picks[key], seg = { before: [0, 0], after: [0, 0] };
  let maxPrize = 0, maxIssue = null;
  r.issues.forEach((iss, i) => {
    const parts = rows[i].split("|"), fh = Number(parts[1][0]), prize = Number(parts[2]);
    const g = D[r.start + i][1] < SPLIT ? seg.before : seg.after; g[0] += fh; g[1]++;
    if (prize > maxPrize) { maxPrize = prize; maxIssue = iss; }
  });
  const z = (g) => ((g[0] / g[1] - C.H0.front.mean) / Math.sqrt(C.H0.front.var / g[1]));
  // 事后分段（2013-08-26 前后）：只作描述，分段点来自旧版对同一批数据的分析
  const regime = {
    before: { periods: seg.before[1], meanF: seg.before[0] / seg.before[1], z: z(seg.before) },
    after: { periods: seg.after[1], meanF: seg.after[0] / seg.after[1], z: z(seg.after), p: C.pTwo(z(seg.after)) },
  };
  const nd = NULL[nb], pFixedMC = mcP(nd.simF, st.prizeFixed), pAllMC = mcP(nd.simA, st.prize);
  Object.assign(st, {
    pFixedMC: pFixedMC.two, pAllMC: pAllMC.two, pAllUpper: pAllMC.upper,
    maxPrize, maxPrizeIssue: maxIssue, retExMax: (st.prize - maxPrize) / st.cost,
    nullRetFixed: [q(nd.simF, 0.025) / nd.cost, q(nd.simF, 0.5) / nd.cost, q(nd.simF, 0.975) / nd.cost],
    nullRetAll: [q(nd.simA, 0.025) / nd.cost, q(nd.simA, 0.5) / nd.cost, q(nd.simA, 0.975) / nd.cost],
  });
  delete st.pFixed; delete st.zFixed; // 正态近似的奖金检验不再使用（见文件开头）
  strategies.push({ id: s.id, name: s.name, group: s.group, desc: s.desc, play: nb === 3 ? "5+3" : "5+2", nb, stats: st, regime });
  tests.push({ key, play: nb, id: s.id, test: "前区命中均值", p: st.pF }, { key, play: nb, id: s.id, test: "后区命中均值", p: st.pB }, { key, play: nb, id: s.id, test: "固定奖奖金（蒙特卡洛）", p: st.pFixedMC });
}
const adj = C.holm(tests.map((x) => x.p));
tests.forEach((x, i) => { x.pHolm = adj[i]; });
// 纯随机基准：20 个固定种子重复（种子 seed1…seed20，用不到撞号模型）
const seeds = {};
for (const nb of [3, 2]) {
  const vals = { meanF: [], meanB: [], retFixed: [], anyRate: [], ret: [] };
  for (let s = 1; s <= 20; s++) {
    const rs = runLab(data, { from: FROM, ids: ["M01"], plays: [nb], seedTag: `seed${s}`, blocks: r.blocks, noCrowd: true });
    const st = summarize(rs.acc[`M01_${nb}`], nb);
    for (const k of Object.keys(vals)) vals[k].push(st[k]);
  }
  const qq = (a) => { const s = a.slice().sort((x, y) => x - y); return { min: s[0], median: (s[9] + s[10]) / 2, max: s[s.length - 1], all: a }; };
  seeds[nb === 3 ? "5+3" : "5+2"] = { n: 20, seeds: "seed1…seed20", meanF: qq(vals.meanF), meanB: qq(vals.meanB), retFixed: qq(vals.retFixed), ret: qq(vals.ret), anyRate: qq(vals.anyRate) };
}
const sig = tests.filter((x) => x.pHolm < 0.05);
const out = {
  schema: 2, generated_at: C.isoBJ(Date.now()), engine: { core: C.CORE_VERSION, lab: C.LAB_VERSION },
  kind: "历史模拟（walk-forward 回测，不是开奖前冻结的记录）",
  data: { last_issue: D[D.length - 1][0], last_date: D[D.length - 1][1], count: D.length, fingerprint: data.fingerprint },
  window: { from: r.issues[0], to: r.issues[r.issues.length - 1], periods: T, from_date: D[r.start][1], to_date: D[D.length - 1][1] },
  models: { crowd_versions: r.used.crowd, crowd: data.crowdMeta, crowd_missing: r.used.crowd.length === 0, m14_blocks: r.used.m14.length, m14_rule: "第 t 期用下标 < floor(t/100)×100 的开奖训练的权重" },
  theory: { front_mean: C.H0.front.mean, back_mean: { "5+3": C.H0.back[3].mean, "5+2": C.H0.back[2].mean }, jackpot_prob: C.PF[5] * C.PB[2][2] },
  null: { sims: SIMS, note: "按每期真实规则和金额，从理论分布抽 2 万遍；浮动奖当期没人中的按 0 计",
    "5+3": { retFixed: [q(NULL[3].simF, 0.025), q(NULL[3].simF, 0.5), q(NULL[3].simF, 0.975)].map((v) => v / NULL[3].cost), retAll: [q(NULL[3].simA, 0.025), q(NULL[3].simA, 0.5), q(NULL[3].simA, 0.975)].map((v) => v / NULL[3].cost) },
    "5+2": { retFixed: [q(NULL[2].simF, 0.025), q(NULL[2].simF, 0.5), q(NULL[2].simF, 0.975)].map((v) => v / NULL[2].cost), retAll: [q(NULL[2].simA, 0.025), q(NULL[2].simA, 0.5), q(NULL[2].simA, 0.975)].map((v) => v / NULL[2].cost) } },
  strategies, seeds,
  tests: { method: "Holm–Bonferroni", m: tests.length, alpha: 0.05, rows: tests, significant_after_correction: sig.map((x) => ({ id: x.id, play: x.play === 3 ? "5+3" : "5+2", test: x.test, p: x.p, pHolm: x.pHolm })) },
  regime_split: SPLIT,
  regime_note: `按 ${SPLIT} 前后分开的前区命中只作描述：这个分段点来自旧版对同一批数据的分析（事后分段），不能当作独立证据。`,
  leakage: { audit: r.leakAudit.length },
  seconds: (Date.now() - t0) / 1000,
};
fs.mkdirSync(path.join(DATA, "backtest", "picks"), { recursive: true });
fs.writeFileSync(path.join(DATA, "backtest", "summary.json"), JSON.stringify(out));
fs.writeFileSync(path.join(DATA, "backtest", "issues.json"), JSON.stringify(r.issues));
for (const [k, rows] of Object.entries(r.picks)) fs.writeFileSync(path.join(DATA, "backtest", "picks", `${k}.json`), JSON.stringify(rows));
console.log("回测", out.window, "用时", out.seconds.toFixed(1), "秒；撞号模型", out.models.crowd_versions.length ? out.models.crowd_versions.length + " 个年份版本" : "无");
console.log("零分布 95% 范围：", JSON.stringify(out.null));
for (const s of strategies) {
  const st = s.stats;
  console.log(`${s.id} ${s.play} ${s.name.padEnd(8, "　")} 前区 ${st.meanF.toFixed(4)} p=${st.pF.toFixed(3)} 后区 ${st.meanB.toFixed(4)} p=${st.pB.toFixed(3)} 固定奖返奖 ${(st.retFixed * 100).toFixed(1)}% p_MC=${st.pFixedMC.toFixed(4)} 总返奖 ${(st.ret * 100).toFixed(1)}% 去掉最大一笔 ${(st.retExMax * 100).toFixed(1)}%（最大 ${st.maxPrize} 元 @${st.maxPrizeIssue}）| 2013-08 后 z=${s.regime.after.z.toFixed(2)}`);
}
console.log("Holm 校正后显著：", JSON.stringify(out.tests.significant_after_correction));
console.log("泄漏审计：", out.leakage.audit);
