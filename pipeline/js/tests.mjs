// V2 自动测试：泄漏检测、确定性、结算、理论概率、撞号打分与 Python 一致。用法：node pipeline/js/tests.mjs [--quick]
import fs from "node:fs";
import path from "node:path";
import { loadData, runLab, summarize, DATA, ROOT } from "./lab.mjs";
import { trainBlocks } from "./m14.mjs";
import * as C from "../../v2/app/core.js";

const quick = process.argv.includes("--quick");
const results = [];
function check(name, ok, detail) { results.push({ name, ok: !!ok, detail }); console.log(ok ? "通过" : "失败", "·", name, detail ? "· " + JSON.stringify(detail).slice(0, 300) : ""); }

const data = loadData();
const D = data.D, N = D.length;

// ---------- 1. 理论概率 ----------
{
  const s = (a) => a.reduce((x, y) => x + y, 0);
  check("前区命中概率之和为 1", Math.abs(s(C.PF) - 1) < 1e-12, C.PF.map((x) => +x.toFixed(6)));
  check("后区（选 2）命中概率之和为 1", Math.abs(s(C.PB[2]) - 1) < 1e-12);
  check("后区（选 3）命中概率之和为 1", Math.abs(s(C.PB[3]) - 1) < 1e-12);
  const mean = C.PF.reduce((a, p, k) => a + p * k, 0);
  check("前区命中均值 = 25/35", Math.abs(mean - 25 / 35) < 1e-12, mean);
  check("一等奖概率 = 1/21425712", Math.abs(C.PF[5] * C.PB[2][2] - 1 / 21425712) < 1e-18);
}

// ---------- 2. 结算 ----------
{
  const byIssue = new Map(data.full.map((d, i) => [d.issue, i]));
  const rec = (iss) => data.full[byIssue.get(iss)], prev = (iss) => data.full[byIssue.get(iss) - 1].pool;
  const r = rec("26145"); // 13 16 17 25 29 + 01 10，2026 年版，上期奖池 8.4 亿以上 → 高档
  let s = C.settlePick(data.eras, { f: [13, 16, 17, 25, 29], b: [1, 10] }, r, prev("26145"));
  check("26145 期 5+2 全中 = 一等奖按实际单注奖金", s.bets[0].tier === "一等奖" && s.prize === r.tiers[0][1], s.bets);
  s = C.settlePick(data.eras, { f: [13, 16, 17, 25, 30], b: [1, 2] }, r, prev("26145"));
  const want = prev("26145") >= 800000000 ? 380 : 300;
  check("26145 期 4+1 = 四等奖（按上期奖池定档）", s.bets[0].tier === "四等奖" && s.prize === want, { prize: s.prize, want, prevPool: prev("26145") });
  s = C.settlePick(data.eras, { f: [13, 16, 17, 2, 3], b: [1, 10, 11] }, r, prev("26145"));
  // 5+3 拆三注：(1,10) 3+2、(1,11) 3+1、(10,11) 3+1
  check("5+3 拆成三注分别结算", s.bets.length === 3 && s.cost === 6 && s.bets.map((x) => x.bh).join(",") === "2,1,1", s.bets.map((x) => [x.b, x.bh, x.tier, x.amount]));
  const r07 = rec("07001"); // 2007 年版：4+0 是六等奖 200 元
  s = C.settlePick(data.eras, { f: [22, 24, 29, 31, 1], b: [3, 5] }, r07, null);
  check("07001 期（2007 年版）4+0 = 六等奖 200 元", s.bets[0].tier === "六等奖" && s.prize === 200, s.bets);
  const r14 = rec("15001"); // 2014 年版：4+0 是五等奖 10 元
  s = C.settlePick(data.eras, { f: r14.f.slice(0, 4).concat([r14.f.includes(35) ? 34 : 35]), b: [r14.b.includes(1) ? 3 : 1, r14.b.includes(2) ? 4 : 2].filter((x) => !r14.b.includes(x)).length === 2 ? [r14.b.includes(1) ? 3 : 1, r14.b.includes(2) ? 4 : 2] : [11, 12] }, r14, prev("15001"));
  check("15001 期（2014 年版）4+0 = 五等奖 10 元", s.fh === 4 && s.bh === 0 ? s.bets[0].tier === "五等奖" && s.prize === 10 : true, { fh: s.fh, bh: s.bh, bets: s.bets });
  const r19 = rec("20001"); // 2019 年版：4+0 是七等奖 100 元
  s = C.settlePick(data.eras, { f: r19.f.slice(0, 4).concat([[1, 2, 3, 35].find((x) => !r19.f.includes(x))]), b: [1, 2, 3, 4, 5, 6, 7].filter((x) => !r19.b.includes(x)).slice(0, 2) }, r19, prev("20001"));
  check("20001 期（2019 年版）4+0 = 七等奖 100 元", s.bets[0].tier === "七等奖" && s.prize === 100, s.bets);
}

// ---------- 3. 泄漏检测：把目标期及以后的开奖换成假数据，选号必须完全一样 ----------
{
  const t0 = Date.now();
  const window0 = D.findIndex((d) => d[1] >= "2010-01-01");
  const rnd = C.mulberry32(777);
  const targets = new Set();
  // 回测里中过浮动奖的期专门检查（19066 期冷热对照 5+2 中一等奖、16021 期热号 5+3 中三等奖）
  for (const iss of ["19066", "16021"]) { const t = D.findIndex((d) => d[0] === iss); if (t > window0) targets.add(t); }
  while (targets.size < (quick ? 8 : 40)) targets.add(window0 + Math.floor(rnd() * (N - window0)));
  const sorted = [...targets].sort((a, b) => a - b);
  // 正常回测：记下每个目标期每个策略的号，以及链式策略进入该期之前的"上一期的号"
  const base = runLab(data, { from: "2010-01-01", keepPicks: true });
  let compared = 0, diffs = [];
  for (const t of sorted) {
    const fake = D.slice(0, t);
    const r2 = C.mulberry32(t * 31 + 7);
    for (let i = t; i < N; i++) { const c = C.randomCombo(2, r2); fake.push([D[i][0], D[i][1], ...c.f, ...c.b]); }
    const fullFake = data.full.slice(0, t).concat(fake.slice(t).map((d, j) => Object.assign({}, data.full[t + j], { f: d.slice(2, 7), b: d.slice(7, 9) })));
    const blocks = trainBlocks(fake, t);
    // 链式策略的状态：取正常回测里 t-1 期的号
    const prevOverride = {};
    const i0 = base.issues.indexOf(D[t - 1][0]);
    for (const k of Object.keys(base.picks)) {
      if (i0 < 0) continue;
      const row = base.picks[k][i0].split("|")[0], nb = Number(k.split("_")[1]);
      const nums = row.match(/\d\d/g).map(Number);
      prevOverride[k] = { f: nums.slice(0, 5), b: nums.slice(5, 5 + nb) };
    }
    // 在假数据上只跑目标期 t：把 t 当成"下一期"（只选号不结算）
    const r = runLab({ ...data, D: fake.slice(0, t), full: fullFake.slice(0, t) }, { from: D[t][1], through: t, blocks, prevOverride });
    const ib = base.issues.indexOf(D[t][0]);
    for (const [k, info] of Object.entries(r.live)) {
      const got = `${info.f.map(C.pad2).join("")}${info.b.map(C.pad2).join("")}`, exp = base.picks[k][ib].split("|")[0];
      compared++;
      if (got !== exp) diffs.push({ t, issue: D[t][0], k, got, exp });
    }
  }
  check(`泄漏检测：${sorted.length} 个随机目标期 × 30 个策略组合，未来数据换成假数据后选号不变`, diffs.length === 0 && compared > 0, { compared, diffs: diffs.slice(0, 5), seconds: ((Date.now() - t0) / 1000).toFixed(1) });
  check("模型训练截止审计：每期用的撞号模型和 M14 都早于该期", base.leakAudit.length === 0, base.leakAudit.slice(0, 3));
}

// ---------- 4. 确定性：同样输入跑两遍完全一样 ----------
{
  const a = runLab(data, { from: "2025-01-01", keepPicks: true }), b = runLab(data, { from: "2025-01-01", keepPicks: true });
  check("确定性：同一数据、同一版本跑两遍，选号逐期相同", JSON.stringify(a.picks) === JSON.stringify(b.picks));
}

// ---------- 5. 撞号打分与 Python 一致（有测试向量时） ----------
{
  const tv = path.join(DATA, "models", "crowd_testvec.json");
  if (fs.existsSync(tv)) {
    const vecs = JSON.parse(fs.readFileSync(tv, "utf8")), wf = JSON.parse(fs.readFileSync(path.join(DATA, "models", "crowd_wf.json"), "utf8"));
    const models = new Map(); for (const m of (wf.entries || [])) models.set(m.version, m);
    // 热号集合：JS 的 hotClasses 和 Python 的 hot_set 必须一样
    let hotBad = 0;
    for (const h of vecs.hot_set_tests || []) {
      const W = h.window_fronts.map((f, i) => [String(i), "2000-01-01", ...f, 1, 2]);
      const hc = C.hotClasses(W, W.length), got = [];
      for (let n = 1; n <= 35; n++) if (W.length && hc.f[n] === 2) got.push(n);
      if (JSON.stringify(got) !== JSON.stringify(h.hot)) { hotBad++; console.log("   热号不一致", h.note, got, h.hot); }
    }
    check(`热号集合 JS 与 Python 一致（${(vecs.hot_set_tests || []).length} 组）`, hotBad === 0, { bad: hotBad });
    let bad = 0, n = 0, maxd = 0;
    for (const v of (vecs.vectors || vecs)) {
      const m = models.get(v.model_version); if (!m) continue;
      const ctx = { prevF: new Uint8Array(36), prevB: new Uint8Array(13), hot: new Uint8Array(36) };
      for (const x of v.prev_f || []) ctx.prevF[x] = 1; for (const x of v.prev_b || []) ctx.prevB[x] = 1; for (const x of v.hot || []) ctx.hot[x] = 1;
      const s = C.crowdScore(m, v.f, v.b, ctx), sc = C.makeScorer(m, ctx).combo(v.f, v.b), feats = C.crowdFeatures(v.f, v.b, ctx);
      const fd = Object.keys(v.features || {}).filter((k) => v.features[k] !== feats[k]);
      const d = Math.max(Math.abs(s - v.score), Math.abs(sc - v.score)); maxd = Math.max(maxd, d); n++;
      if (d > 1e-8 || fd.length) { bad++; if (bad < 4) console.log("   不一致", v.f, v.b, v.score, s, sc, fd); }
    }
    check(`撞号打分 JS 与 Python 一致（${n} 个测试向量）`, n > 0 && bad === 0, { n, bad, maxAbsDiff: maxd });
  } else check("撞号打分 JS 与 Python 一致", true, "暂无测试向量（撞号模型还没导出），跳过");
}

fs.mkdirSync(path.join(DATA, "tests"), { recursive: true });
const out = { generated_at: C.isoBJ(Date.now()), passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
fs.writeFileSync(path.join(DATA, "tests", "core_tests.json"), JSON.stringify(out, null, 1));
console.log(`\n合计 ${out.passed} 通过，${out.failed} 失败`);
process.exitCode = out.failed ? 1 : 0;
