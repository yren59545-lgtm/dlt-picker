// 策略实验室：walk-forward 回测引擎 + 下一期选号（冻结用同一条代码路径）。
// 第 t 期（下标）的号只用 D[0..t-1] 算；撞号模型用"开奖年份之前"训练的那一版；M14 用 floor(t/100)*100 之前训练的权重。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as C from "../../v2/app/core.js";
import { trainBlocks, blockFor } from "./m14.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// DLT_DATA_DIR：测试时指向一份数据副本（不动真实的 v2/data）
export const DATA = process.env.DLT_DATA_DIR ? path.resolve(process.env.DLT_DATA_DIR) : path.join(ROOT, "v2", "data");
export const readJSON = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

export function loadData() {
  const full = readJSON(path.join(DATA, "draws_full.json"));
  const D = full.draws.map((d) => [d.issue, d.date, ...d.f, ...d.b]);
  const rules = readJSON(path.join(DATA, "rules.json"));
  // 撞号模型：crowd_wf.json 里每个测试年份一条参数（只用该年以前的数据训练）。正式模型 = champion.family 那一族；
  // 旧版做法（v1-recipe）的逐年参数也在里面，只用来对比。
  let crowdWF = {}, crowdV1 = {}, crowdMeta = null;
  const wfPath = path.join(DATA, "models", "crowd_wf.json");
  if (fs.existsSync(wfPath)) {
    const wf = readJSON(wfPath);
    const fam = wf.champion ? wf.champion.family : null;
    crowdMeta = { champion: wf.champion || null, file: "models/crowd_wf.json", generated_at: wf.generated_at };
    for (const m of wf.entries || []) {
      if (m.family === fam) crowdWF[String(m.test_year)] = m;
      else if (m.family === "v1-recipe") crowdV1[String(m.test_year)] = m;
    }
  }
  return { full: full.draws, D, eras: rules.eras, crowdWF, crowdV1, crowdMeta, fingerprint: full.fingerprint };
}
export function fingerprintOf(D, end) {
  const canon = D.slice(0, end).map((d) => `${d[0]} ${d[1]} ${d.slice(2, 7).join(",")}+${d.slice(7, 9).join(",")}`).join("\n");
  return crypto.createHash("sha256").update(canon, "utf8").digest("hex");
}

// 第 t 期（t = D.length 表示下一期）选号用到的全部输入：撞号模型、打分器、随机分布、M14 分数。只读 D[0..t-1]。
export function envAt(data, t, blocks, opts = {}) {
  const { D, crowdWF } = data, N = D.length;
  const nxt = t === N ? C.nextDraws(D[N - 1][0], D[N - 1][1], 1)[0] : null;
  const issue = nxt ? nxt.issue : D[t][0], date = nxt ? nxt.date : D[t][1];
  const model = opts.noCrowd ? null : crowdWF[date.slice(0, 4)] || null;
  let ctx, scorer, dist;
  const cache = opts.cache || null, ck = cache && model ? `${t}|${model.version}|${N}` : null;
  if (ck && cache[ck]) ({ ctx, scorer, dist } = cache[ck]);
  else {
    ctx = C.crowdContext(D, t); scorer = C.makeScorer(model, ctx);
    dist = scorer ? { 2: C.crowdDist(scorer, 2), 3: C.crowdDist(scorer, 3) } : { 2: null, 3: null };
    if (ck) cache[ck] = { ctx, scorer, dist };
  }
  const blk = blockFor(blocks, t);
  const m14 = blk ? { f: C.m14Scores(blk.f, D, t, "f"), b: C.m14Scores(blk.b, D, t, "b") } : { f: fallbackScores(D, t, "f"), b: fallbackScores(D, t, "b") };
  return { t, issue, date, isLive: t === N, model, ctx, scorer, dist, blk, m14 };
}
// 一个策略在第 t 期的号（含撞号指数）
export function pickAt(id, nb, D, ev, prev, seedTag) {
  const p = C.labPick(id, D, ev.t, { issue: ev.issue, nb, scorer: ev.scorer, dist: ev.dist[nb], prev, m14: ev.m14, seedTag });
  const score = ev.scorer ? ev.scorer.combo(p.f, p.b) : null;
  return { f: p.f, b: p.b, seedKey: p.seedKey || null, seed: p.seed != null ? p.seed : null,
    crowd: score == null ? null : { index: Math.exp(score - C.median(ev.dist[nb])), pct: C.pctBelow(ev.dist[nb], score), model: ev.model.version } };
}

function newAcc() {
  return { n: 0, bets: 0, cost: 0, prize: 0, prizeFixed: 0, floatingHits: [], unknown: 0, fh: [0, 0, 0, 0, 0, 0], bh: [0, 0, 0], joint: Array.from({ length: 6 }, () => [0, 0, 0]),
    tiers: {}, sumF: 0, sumF2: 0, sumB: 0, sumB2: 0, sumFixed2: 0, expFixed: 0, varFixed: 0, expAll: 0, pAnyExp: 0, any: 0, cum: 0, peak: 0, maxDD: 0, streak: 0, maxStreak: 0, streakEnd: null, eras: {} };
}
function addEra(acc, era, fh, prize, prizeFixed, cost, ex) {
  const e = acc.eras[era] || (acc.eras[era] = { n: 0, cost: 0, prize: 0, prizeFixed: 0, sumF: 0, expFixed: 0 });
  e.n++; e.cost += cost; e.prize += prize; e.prizeFixed += prizeFixed; e.sumF += fh; e.expFixed += ex;
}

// opts: { from: "2010-01-01", through: D.length（含：t=D.length 表示下一期，只选号不结算）, ids, plays, seedTag, prevOverride, keepPicks, blocks, noCrowd, cache }
export function runLab(data, opts = {}) {
  const { D, full, eras } = data, N = D.length;
  const from = opts.from || "2010-01-01", through = opts.through == null ? N - 1 : opts.through;
  const ids = opts.ids || C.LAB_IDS, plays = opts.plays || [3, 2];
  let start = D.findIndex((d) => d[1] >= from);
  if (start < 0) start = N;
  const blocks = opts.blocks || trainBlocks(D, Math.max(through, 200));
  const nxt = C.nextDraws(D[N - 1][0], D[N - 1][1], 1)[0];
  const acc = {}, picks = {}, state = {};
  for (const id of ids) for (const nb of plays) { acc[`${id}_${nb}`] = newAcc(); picks[`${id}_${nb}`] = []; state[`${id}_${nb}`] = (opts.prevOverride && opts.prevOverride[`${id}_${nb}`]) || null; }
  const issues = [], live = {}, used = { crowd: new Set(), m14: new Set() };
  const leakAudit = [];
  for (let t = start; t <= through; t++) {
    const ev = envAt(data, t, blocks, opts), issue = ev.issue;
    if (ev.model) {
      used.crowd.add(ev.model.version);
      // 撞号模型的训练截止必须早于这一期
      if (ev.model.trained_through && !(ev.model.trained_through.issue < issue)) leakAudit.push({ t, issue, what: "撞号模型训练截止不早于目标期", model: ev.model.version });
    }
    if (ev.blk) { used.m14.add(ev.blk.trained_end); if (!(ev.blk.trained_end <= t)) leakAudit.push({ t, issue, what: "M14 训练截止不早于目标期" }); }
    const rec = ev.isLive ? null : full[t], prevPool = t > 0 ? full[t - 1].pool : null;
    let exp = null;
    if (!ev.isLive) { issues.push(issue); exp = { 2: { fixed: C.periodExpect(eras, rec, prevPool, 2, false), all: C.periodExpect(eras, rec, prevPool, 2, true) }, 3: { fixed: C.periodExpect(eras, rec, prevPool, 3, false), all: C.periodExpect(eras, rec, prevPool, 3, true) } }; }
    for (const id of ids) for (const nb of plays) {
      const key = `${id}_${nb}`;
      const info = pickAt(id, nb, D, ev, state[key], opts.seedTag);
      const pick = { f: info.f, b: info.b };
      state[key] = pick;
      if (ev.isLive) { live[key] = info; continue; }
      const s = C.settlePick(eras, pick, rec, prevPool), a = acc[key];
      let fixed = 0;
      for (const b of s.bets) {
        if (b.k >= 0) { const tk = `${s.era}|${b.tier}`; a.tiers[tk] = (a.tiers[tk] || 0) + 1; }
        if (!b.floating) fixed += b.amount; else if (b.k >= 0) { if (b.known) a.floatingHits.push({ issue, tier: b.tier, amount: b.amount }); else a.unknown++; }
      }
      a.n++; a.bets += s.bets.length; a.cost += s.cost; a.prize += s.prize; a.prizeFixed += fixed; a.sumFixed2 += fixed * fixed;
      a.fh[s.fh]++; a.bh[s.bh]++; a.joint[s.fh][s.bh]++; a.sumF += s.fh; a.sumF2 += s.fh * s.fh; a.sumB += s.bh; a.sumB2 += s.bh * s.bh;
      const e = exp[nb];
      a.expFixed += e.fixed.mean; a.varFixed += e.fixed.var; a.expAll += e.all.mean; a.pAnyExp += e.all.pAny;
      if (s.prize > 0) a.any++;
      a.cum += s.prize - s.cost; if (a.cum > a.peak) a.peak = a.cum; if (a.peak - a.cum > a.maxDD) a.maxDD = a.peak - a.cum;
      if (s.prize > 0) a.streak = 0; else { a.streak++; if (a.streak > a.maxStreak) { a.maxStreak = a.streak; a.streakEnd = issue; } }
      addEra(a, s.era, s.fh, s.prize, fixed, s.cost, e.fixed.mean);
      if (opts.keepPicks) picks[key].push(`${pick.f.map(C.pad2).join("")}${pick.b.map(C.pad2).join("")}|${s.fh}${s.bh}|${s.prize}`);
    }
  }
  return { acc, picks, issues, live, nextIssue: nxt, start, through, used: { crowd: [...used.crowd], m14: [...used.m14] }, leakAudit, blocks };
}
function fallbackScores(D, t, zone) {
  // 训练数据不足 200 期时 M14 没有模型：用近 30 期热号排名代替（只影响 2009 年以前，回测从 2010 年开始）
  const n = zone === "f" ? 35 : 12, r = C.rankHot(D, t, zone), s = new Float64Array(n + 1);
  r.forEach((x, i) => { s[x] = n - i; });
  return s;
}

// 把累加器变成报告用的统计量
export function summarize(a, nb) {
  const n = a.n, h0f = C.H0.front, h0b = C.H0.back[nb];
  const meanF = a.sumF / n, meanB = a.sumB / n;
  const sdF = Math.sqrt(Math.max(0, a.sumF2 / n - meanF * meanF)), sdB = Math.sqrt(Math.max(0, a.sumB2 / n - meanB * meanB));
  const zF = (meanF - h0f.mean) / Math.sqrt(h0f.var / n), zB = (meanB - h0b.mean) / Math.sqrt(h0b.var / n);
  const zFixed = (a.prizeFixed - a.expFixed) / Math.sqrt(a.varFixed);
  const perCost = a.cost / n, mFixed = a.prizeFixed / n, sdFixed = Math.sqrt(Math.max(0, a.sumFixed2 / n - mFixed * mFixed));
  const eras = {};
  for (const [k, e] of Object.entries(a.eras)) eras[k] = { n: e.n, cost: e.cost, prize: e.prize, ret: e.prize / e.cost, retFixed: e.prizeFixed / e.cost, retFixedExp: e.expFixed / e.cost, meanF: e.sumF / e.n };
  return {
    periods: n, bets: a.bets, cost: a.cost, prize: a.prize, pnl: a.prize - a.cost, ret: a.prize / a.cost,
    prizeFixed: a.prizeFixed, retFixed: a.prizeFixed / a.cost, retFixedCI: [(mFixed - 1.96 * sdFixed / Math.sqrt(n)) / perCost, (mFixed + 1.96 * sdFixed / Math.sqrt(n)) / perCost],
    expFixed: a.expFixed, retFixedExp: a.expFixed / a.cost, zFixed, pFixed: C.pTwo(zFixed), expAll: a.expAll, retAllExp: a.expAll / a.cost,
    floatingHits: a.floatingHits, floatingUnknown: a.unknown,
    fhDist: a.fh, bhDist: a.bh, joint: a.joint, tiers: a.tiers,
    meanF, meanFCI: [meanF - 1.96 * sdF / Math.sqrt(n), meanF + 1.96 * sdF / Math.sqrt(n)], h0MeanF: h0f.mean, zF, pF: C.pTwo(zF),
    meanB, meanBCI: [meanB - 1.96 * sdB / Math.sqrt(n), meanB + 1.96 * sdB / Math.sqrt(n)], h0MeanB: h0b.mean, zB, pB: C.pTwo(zB),
    anyRate: a.any / n, anyRateExp: a.pAnyExp / n, maxDrawdown: a.maxDD, longestLosing: a.maxStreak, longestLosingEnd: a.streakEnd, eras,
  };
}
