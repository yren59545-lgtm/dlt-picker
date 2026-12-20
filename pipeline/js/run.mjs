// V2 每期自动流程（GitHub Actions 每小时跑一次；本机也能跑）：
//   1. 核对已冻结记录的指纹（被改过就报警）
//   2. 结算：已开奖的冻结记录 → settle/<期号>.json（浮动奖还没公布时先出"待公布"版，公布后换成正式版；正式版以后不再改）
//   3. 复盘：正式结算之后 → reports/<期号>.json（中文复盘，写一次，不再改）
//   4. 冻结：下一期在停售（推算开奖日的 20:00，北京时间）之前，冻结 15 个策略 × 5+3/5+2 共 30 组号 → frozen/<期号>.json（只写一次）
//      已开奖或已过停售时间的期不再生成；数据检查没过、撞号模型没按规则重训时暂停冻结并报警
//   5. 前瞻成绩 forward.json、模型登记 models/registry.json、冻结索引 frozen/index.json、系统状态 status.json、运行日志 runs.jsonl
// 用法：node pipeline/js/run.mjs [--now 2026-12-21T19:30:00+08:00]（--now 只用于测试）
// 有文件变化时，GITHUB_OUTPUT 写 changed=true。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { loadData, envAt, pickAt, fingerprintOf, DATA, readJSON } from "./lab.mjs";
import { trainBlocks } from "./m14.mjs";
import * as C from "../../v2/app/core.js";

const argv = process.argv.slice(2);
const argVal = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const NOW = argVal("--now") ? Date.parse(argVal("--now")) : Date.now();
const nowISO = C.isoBJ(NOW);
const DIR = { frozen: path.join(DATA, "frozen"), settle: path.join(DATA, "settle"), reports: path.join(DATA, "reports"), models: path.join(DATA, "models") };
for (const d of Object.values(DIR)) fs.mkdirSync(d, { recursive: true });
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const PLAY = { 3: "5+3", 2: "5+2" };
const P51 = C.PF[5] * C.PB[2][1];
const CHECKPOINTS = [[30, "初步检查"], [100, "稳定性检查"], [200, "长期检查"], [500, "进一步验证"]];
const changes = [], alerts = [];

function writeIfChanged(file, obj, ignore = ["generated_at"]) {
  const strip = (o) => { const c = { ...o }; for (const k of ignore) delete c[k]; return JSON.stringify(c); };
  const old = fs.existsSync(file) ? readJSON(file) : null;
  if (old && strip(old) === strip(obj)) return false;
  fs.writeFileSync(file + ".tmp", JSON.stringify(obj, null, 1));
  fs.renameSync(file + ".tmp", file);
  return true;
}
function writeOnce(file, obj) {
  try { fs.writeFileSync(file, JSON.stringify(obj, null, 1), { flag: "wx" }); return true; } catch (e) { if (e.code === "EEXIST") return false; throw e; }
}
const seal = (rec) => ({ ...rec, hash: sha(JSON.stringify(rec)) });
function sealOk(rec) { const { hash, ...body } = rec; return sha(JSON.stringify(body)) === hash; }
function spearman(a, b) {
  const rank = (v) => { const idx = v.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]), r = new Array(v.length); let i = 0;
    while (i < idx.length) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2; i = j + 1; } return r; };
  const ra = rank(a), rb = rank(b), n = a.length, ma = ra.reduce((s, x) => s + x, 0) / n, mb = rb.reduce((s, x) => s + x, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (ra[i] - ma) * (rb[i] - mb); saa += (ra[i] - ma) ** 2; sbb += (rb[i] - mb) ** 2; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : null;
}

// ---------------------------------------------------------------- 读数据
const data = loadData();
const { D, full, eras } = data, N = D.length;
const byIssue = new Map(full.map((d, i) => [d.issue, i]));
const quality = fs.existsSync(path.join(DATA, "quality.json")) ? readJSON(path.join(DATA, "quality.json")) : null;
const calendar = fs.existsSync(path.join(DATA, "calendar.json")) ? readJSON(path.join(DATA, "calendar.json")) : { closed: [] };
const wf = fs.existsSync(path.join(DIR.models, "crowd_wf.json")) ? readJSON(path.join(DIR.models, "crowd_wf.json")) : null;
const crowdByVersion = new Map((wf ? wf.entries : []).map((e) => [e.version, e]));
const LABBY = Object.fromEntries(C.LAB.map((s) => [s.id, s]));

const frozen = new Map();
for (const f of fs.readdirSync(DIR.frozen).filter((x) => /^\d{5}\.json$/.test(x)).sort()) {
  const rec = readJSON(path.join(DIR.frozen, f));
  if (!sealOk(rec)) alerts.push({ level: "严重", text: `冻结记录 ${rec.issue} 的指纹对不上：文件被改过，这一期的成绩不再可信` });
  frozen.set(rec.issue, rec);
}
const missedFile = path.join(DIR.frozen, "missed.json");
const missed = fs.existsSync(missedFile) ? readJSON(missedFile) : { note: "错过冻结时间的期（没有开奖前冻结记录，也不会补生成）", issues: [] };

// ---------------------------------------------------------------- 2. 结算  3. 复盘
function settleOf(fr) {
  const i = byIssue.get(fr.issue);
  const rec = full[i], prevPool = i > 0 ? full[i - 1].pool : null;
  const pending = rec.check && rec.check.tiers === "待公布";
  const rows = fr.picks.map((p) => {
    const s = C.settlePick(eras, { f: p.f, b: p.b }, rec, prevPool);
    return { id: p.id, name: p.name, play: p.play, f: p.f, b: p.b, fh: s.fh, bh: s.bh, hitF: s.hitF, hitB: s.hitB, prize: s.prize, cost: s.cost, unknown: s.unknown,
      bets: s.bets.map((x) => ({ b: x.b, bh: x.bh, tier: x.tier, amount: x.amount, known: x.known })) };
  });
  const expect = {};
  for (const nb of [3, 2]) { const e = C.periodExpect(eras, rec, prevPool, nb, true); expect[PLAY[nb]] = { mean: r6(e.mean), pAny: r6(e.pAny) }; }
  return { schema: 1, kind: "开奖前冻结记录的结算（模拟金额）", issue: fr.issue, frozen_hash: fr.hash,
    draw: { date: rec.date, f: rec.f, b: rec.b, era: rec.era, level: rec.level, tiers: rec.tiers, tiers_status: rec.check.tiers },
    prize_status: pending ? "待公布" : "已公布", theory: { front_mean: r6(C.H0.front.mean), back_mean: { "5+3": 0.5, "5+2": r6(1 / 3) }, expect }, rows, settled_at: nowISO };
}
function reportOf(fr, st, fwdN) {
  const pick = (r) => `${r.f.map(C.pad2).join(" ")} + ${r.b.map(C.pad2).join(" ")}`;
  const hits = (r) => (r.hitF.length || r.hitB.length ? `${r.hitF.map(C.pad2).join(" ") || "—"} + ${r.hitB.map(C.pad2).join(" ") || "—"}` : "没有");
  const tierText = (r) => { const t = r.bets.filter((x) => x.tier).map((x) => x.tier + (x.known ? "" : "（金额未知）")); return t.length ? t.join("、") : "未中奖"; };
  const lines = [], rank = {};
  lines.push(`第 ${st.issue} 期复盘（${st.draw.date} 开奖）`);
  lines.push(`一、开奖号码：${st.draw.f.map(C.pad2).join(" ")} + ${st.draw.b.map(C.pad2).join(" ")}（${st.draw.era} 规则${st.draw.level ? "，固定奖" + st.draw.level : ""}）`);
  lines.push(`二、开奖前冻结：${fr.generated_at} 冻结，${fr.picks.length} 组号（15 个策略 × 5+3 / 5+2），用到 ${fr.input.last_issue} 期为止的数据，记录指纹 ${fr.hash.slice(0, 12)}…`);
  for (const play of ["5+3", "5+2"]) {
    const rows = st.rows.filter((r) => r.play === play).sort((a, b) => (b.prize - a.prize) || (b.fh - a.fh) || (b.bh - a.bh) || (a.id < b.id ? -1 : 1));
    rank[play] = rows.map((r, k) => ({ rank: k + 1, id: r.id, name: r.name, fh: r.fh, bh: r.bh, prize: r.prize, cost: r.cost }));
    lines.push(`三、${play}（每组 ${play === "5+3" ? 6 : 2} 元，模拟）各策略命中，按奖金、命中个数排：`);
    for (const r of rows) lines.push(`   ${r.id} ${r.name}：${pick(r)}；前区中 ${r.fh} 个、后区中 ${r.bh} 个（${hits(r)}）；${tierText(r)}，奖金 ${r.prize} 元`);
    const base = rows.find((r) => r.id === "M01"), e = st.theory.expect[play];
    lines.push(`   纯随机基准 M01：前区中 ${base.fh}、后区中 ${base.bh}，奖金 ${base.prize} 元。理论上任何一组 ${play} 平均中前区 ${st.theory.front_mean.toFixed(3)} 个、后区 ${play === "5+3" ? "0.500" : "0.333"} 个，这一期的奖金期望约 ${e.mean.toFixed(2)} 元，中任意奖的概率 ${(e.pAny * 100).toFixed(1)}%。`);
  }
  const stage = CHECKPOINTS.filter(([n]) => fwdN >= n).pop();
  lines.push(`四、这一期说明什么：单期开奖的结果主要是运气，任何一个策略这一期中得多或少，都不能说明它有效或无效，这里也不推测原因。`);
  lines.push(`五、是否需要进一步验证：需要。真实开奖前冻结的样本累计 ${fwdN} 期，${stage ? "已到 " + stage[0] + " 期" + stage[1] + "点" : "还没到 30 期初步检查点"}；即使到了检查点，也只说明样本够看一看，不说明有效。`);
  return { schema: 1, kind: "开奖复盘", issue: st.issue, generated_at: nowISO, frozen_hash: fr.hash, draw: st.draw, rank, forward_periods: fwdN, text: lines };
}

const settledFinal = [];
for (const [iss, fr] of frozen) {
  if (!byIssue.has(iss)) continue; // 还没开奖
  const sf = path.join(DIR.settle, `${iss}.json`), old = fs.existsSync(sf) ? readJSON(sf) : null;
  if (old && old.prize_status === "已公布") { settledFinal.push(iss); continue; }
  const st = settleOf(fr);
  if (!old) { writeOnce(sf, st); changes.push(`结算 ${iss}（${st.prize_status}）`); }
  else if (st.prize_status === "已公布") { fs.writeFileSync(sf, JSON.stringify(st, null, 1)); changes.push(`结算 ${iss}：浮动奖已公布，换成正式结算`); }
  if (st.prize_status === "已公布") settledFinal.push(iss);
}
settledFinal.sort();
settledFinal.forEach((iss, k) => {
  const rf = path.join(DIR.reports, `${iss}.json`);
  if (fs.existsSync(rf)) return;
  if (writeOnce(rf, reportOf(frozen.get(iss), readJSON(path.join(DIR.settle, `${iss}.json`)), k + 1))) changes.push(`复盘 ${iss}`);
});

// ---------------------------------------------------------------- 4. 冻结下一期
const last = D[N - 1], nxt = C.nextDraws(last[0], last[1], 1, calendar.closed)[0];
const closeAt = C.closeUTC(nxt.date);
let freeze;
const BT = { issues: null, picks: {} };
function btPick(key, iss) {
  // 历史模拟（回测）里这个策略在某一期的号
  const f = path.join(DATA, "backtest", "issues.json");
  if (!BT.issues) BT.issues = fs.existsSync(f) ? new Map(readJSON(f).map((x, i) => [x, i])) : new Map();
  const i = BT.issues.get(iss); if (i == null) return null;
  if (!BT.picks[key]) { const pf = path.join(DATA, "backtest", "picks", `${key}.json`); BT.picks[key] = fs.existsSync(pf) ? readJSON(pf) : []; }
  const s = BT.picks[key][i]; if (!s) return null;
  const nums = s.split("|")[0].match(/\d\d/g).map(Number);
  return { f: nums.slice(0, 5), b: nums.slice(5) };
}
function doFreeze(model) {
  const blocks = trainBlocks(D, N), cache = {};
  const ev = envAt(data, N, blocks);
  if (!ev.blk) throw new Error("M14 没有可用的训练块");
  const picks = [], prevSrc = {};
  for (const s of C.LAB) for (const nb of [3, 2]) {
    const key = `${s.id}_${nb}`;
    let prev = null;
    if (C.CHAIN[s.id]) {
      // 链式策略的"上一期的号" = 这个策略自己上一期的号：先找冻结记录，再找历史模拟，都没有就从最近一个已知的号往后逐期推
      let j = N - 1, known = null, src = null;
      for (; j >= 0; j--) {
        const fr = frozen.get(D[j][0]), p = fr && fr.picks.find((x) => x.id === s.id && x.play === PLAY[nb]);
        if (p) { known = { f: p.f, b: p.b }; src = `${D[j][0]} 期冻结记录`; break; }
        const bp = btPick(key, D[j][0]);
        if (bp) { known = bp; src = `${D[j][0]} 期历史模拟`; break; }
      }
      prev = known;
      for (let t = j + 1; known && t <= N - 1; t++) { const e2 = envAt(data, t, blocks, { cache }); const q = pickAt(s.id, nb, D, e2, prev); prev = { f: q.f, b: q.b }; }
      prevSrc[key] = known ? (j === N - 1 ? src : `${src}，再往后推 ${N - 1 - j} 期`) : "没有已知的号，用固定种子起步";
    }
    const info = pickAt(s.id, nb, D, ev, prev);
    picks.push({ id: s.id, name: s.name, group: s.group, play: PLAY[nb], f: info.f, b: info.b, method: s.desc, prev: prev ? { f: prev.f, b: prev.b, from: prevSrc[key] } : null,
      seed: info.seed, seed_key: info.seedKey, crowd_index: info.crowd ? r6(info.crowd.index) : null, crowd_pct: info.crowd ? r6(info.crowd.pct) : null, cost: nb === 3 ? 6 : 2 });
  }
  return seal({
    schema: 1, kind: "开奖前冻结", issue: nxt.issue,
    expected_draw: { date: nxt.date, weekday: C.WD[nxt.wd], draw_time: "21:25", sales_close: "20:00", note: "开奖日按每周一、三、六推算（休市段见 calendar.json），以官方公告为准" },
    generated_at: nowISO,
    engine: { core: C.CORE_VERSION, lab: C.LAB_VERSION, commit: process.env.GITHUB_SHA || null, runner: process.env.GITHUB_ACTIONS ? "GitHub Actions" : "本机" },
    input: { last_issue: last[0], last_date: last[1], count: N, cutoff: `${last[1]} 开奖之后`, fingerprint: fingerprintOf(D, N) },
    models: {
      crowd: { version: model.version, family: model.family, trained_through: model.trained_through, n_train: model.n_train },
      m14: { trained_end: ev.blk.trained_end, rows: ev.blk.rows, w_front: ev.blk.f.map(r6), w_back: ev.blk.b.map(r6) },
    },
    stake: { per_bet: 2, "5+3": 6, "5+2": 2, note: "模拟金额，不是真实购买" },
    picks,
    status: "已冻结",
    settlement: { status: "等待开奖", where: `settle/${nxt.issue}.json`, note: "本文件冻结后不再改动；结算状态以 frozen/index.json 和 settle 目录为准" },
  });
}
if (frozen.has(nxt.issue)) {
  const fr = frozen.get(nxt.issue);
  freeze = { issue: nxt.issue, state: "已冻结", at: fr.generated_at, hash: fr.hash };
} else if (NOW >= closeAt) {
  freeze = { issue: nxt.issue, state: "错过冻结时间", note: `推算的开奖日 ${nxt.date} 20:00 已过，这一期不再生成` };
  if (!missed.issues.some((x) => x.issue === nxt.issue)) { missed.issues.push({ issue: nxt.issue, expected_date: nxt.date, noticed_at: nowISO }); changes.push(`记下错过冻结的 ${nxt.issue}`); }
  alerts.push({ level: "警告", text: `第 ${nxt.issue} 期在停售前没有冻结（自动任务没有按时运行，或数据没更新上）` });
} else {
  const year = nxt.date.slice(0, 4), model = data.crowdWF[year] || null;
  const lastBefore = [...full].reverse().find((d) => d.date < `${year}-01-01`);
  let why = null;
  if (!quality) why = "还没有数据质量报告（quality.json）";
  else if (quality.last !== last[0]) why = `数据质量报告停在 ${quality.last} 期，和数据库最新一期 ${last[0]} 不一致`;
  else if (quality.problems.length) why = `数据检查有 ${quality.problems.length} 个问题`;
  else if (!model) why = `缺 ${year} 年的撞号模型`;
  else if (!lastBefore || (model.data_through || model.trained_through).issue !== lastBefore.issue) why = `${year} 年的撞号模型还没用 ${Number(year) - 1} 年的全部开奖重训（现在训练到 ${(model.data_through || model.trained_through).issue}，应到 ${lastBefore ? lastBefore.issue : "?"}）`;
  else if (!(model.trained_through.issue < nxt.issue)) why = "撞号模型的训练截止不早于目标期";
  if (why) {
    freeze = { issue: nxt.issue, state: "暂停冻结", note: why };
    alerts.push({ level: "警告", text: `第 ${nxt.issue} 期暂停冻结：${why}` });
  } else {
    const rec = doFreeze(model);
    if (writeOnce(path.join(DIR.frozen, `${nxt.issue}.json`), rec)) { frozen.set(nxt.issue, rec); changes.push(`冻结 ${nxt.issue}（30 组）`); }
    const fr = frozen.get(nxt.issue);
    freeze = { issue: nxt.issue, state: "已冻结", at: fr.generated_at, hash: fr.hash };
  }
}
if (changes.some((c) => c.startsWith("记下错过"))) fs.writeFileSync(missedFile, JSON.stringify(missed, null, 1));

// ---------------------------------------------------------------- 5. 前瞻成绩
const fwd = {}, crowdRows = [];
const finals = settledFinal.map((iss) => readJSON(path.join(DIR.settle, `${iss}.json`)));
for (const st of finals) {
  for (const r of st.rows) {
    const key = `${r.id}_${r.play === "5+3" ? 3 : 2}`;
    const a = fwd[key] || (fwd[key] = { id: r.id, name: r.name, play: r.play, periods: 0, cost: 0, prize: 0, fh: [0, 0, 0, 0, 0, 0], bh: [0, 0, 0], sumF: 0, sumB: 0, any: 0, maxPrize: 0, unknown: 0 });
    a.periods++; a.cost += r.cost; a.prize += r.prize; a.fh[r.fh]++; a.bh[r.bh]++; a.sumF += r.fh; a.sumB += r.bh;
    if (r.prize > 0) a.any++; if (r.prize > a.maxPrize) a.maxPrize = r.prize; if (r.unknown) a.unknown++;
  }
  const i = byIssue.get(st.issue), rec = full[i], fr = frozen.get(st.issue);
  if (rec.sales && rec.tiers[1] && rec.tiers[1][0] != null && rec.check.tiers !== "待确认") {
    const y = Math.log((rec.tiers[1][0] + 0.5) / ((rec.sales / 2) * P51)), ctx = C.crowdContext(D, i);
    const champ = crowdByVersion.get(fr.models.crowd.version), v1 = data.crowdV1[rec.date.slice(0, 4)];
    crowdRows.push({ issue: st.issue, y: r6(y), champion: champ ? r6(C.crowdScore(champ, rec.f, rec.b, ctx)) : null, v1: v1 ? r6(C.crowdScore(v1, rec.f, rec.b, ctx)) : null });
  }
}
const nFwd = finals.length;
for (const a of Object.values(fwd)) {
  const nb = a.play === "5+3" ? 3 : 2;
  a.meanF = a.sumF / a.periods; a.meanB = a.sumB / a.periods; a.ret = a.prize / a.cost;
  a.zF = (a.meanF - C.H0.front.mean) / Math.sqrt(C.H0.front.var / a.periods); a.pF = C.pTwo(a.zF);
  a.zB = (a.meanB - C.H0.back[nb].mean) / Math.sqrt(C.H0.back[nb].var / a.periods); a.pB = C.pTwo(a.zB);
}
const evalFile = path.join(DIR.models, "crowd_eval.json");
const btRho = fs.existsSync(evalFile) && wf ? (() => { const ev = readJSON(evalFile); const fam = ev.champion.family; return ev.models[fam].pooled.spearman_pooled; })() : null;
const crowdFwd = { n: crowdRows.length, rows: crowdRows, backtest_spearman: btRho, note: "撞号模型的前瞻检验：开奖前冻结的模型版本，给开出来的那注号打分，和真实的二等奖注数比（间接估计，不是购买人数）" };
if (crowdRows.length >= 10) {
  crowdFwd.spearman_champion = spearman(crowdRows.map((r) => r.champion), crowdRows.map((r) => r.y));
  const v1rows = crowdRows.filter((r) => r.v1 != null);
  crowdFwd.spearman_v1 = v1rows.length >= 10 ? spearman(v1rows.map((r) => r.v1), v1rows.map((r) => r.y)) : null;
  if (crowdRows.length >= 30 && btRho != null && crowdFwd.spearman_champion != null) {
    const se = 1 / Math.sqrt(crowdRows.length - 3), zf = Math.atanh(Math.max(-0.999, Math.min(0.999, crowdFwd.spearman_champion)));
    crowdFwd.degraded = zf + 1.96 * se < Math.atanh(btRho);
    crowdFwd.degrade_rule = "前瞻 Spearman 的 95% 上限低于回测值 → 标记'可能退化'（只报警，不自动换模型）";
    if (crowdFwd.degraded) alerts.push({ level: "警告", text: "撞号模型前瞻表现明显低于回测，可能退化，需要人工检查" });
  }
} else crowdFwd.status = `样本不足（${crowdRows.length} 期，至少 10 期才算相关系数）`;
const stage = CHECKPOINTS.filter(([n]) => nFwd >= n).pop();
const forward = {
  schema: 1, generated_at: nowISO, kind: "真实开奖前冻结记录的成绩（模拟金额）", periods: nFwd, issues: settledFinal,
  checkpoint: { reached: stage ? { n: stage[0], name: stage[1] } : null, next: (CHECKPOINTS.find(([n]) => nFwd < n) || [null, "已过全部检查点"]).slice(0, 2),
    all: CHECKPOINTS.map(([n, name]) => ({ n, name, reached: nFwd >= n })), note: "到了检查点只说明样本够看一看，不代表有效；所有策略和纯随机基准比，同时做多重检验校正" },
  strategies: Object.values(fwd).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : b.play.localeCompare(a.play))),
  holm: (() => { const rows = Object.values(fwd); if (!rows.length) return null; const ps = rows.flatMap((a) => [a.pF, a.pB]); const adj = C.holm(ps); return rows.map((a, k) => ({ id: a.id, play: a.play, pF: adj[2 * k], pB: adj[2 * k + 1] })); })(),
  crowd: crowdFwd,
};
if (writeIfChanged(path.join(DATA, "forward.json"), forward)) changes.push("更新前瞻成绩");

// ---------------------------------------------------------------- 冻结索引、模型登记、系统状态
const index = { schema: 1, generated_at: nowISO, frozen: [...frozen.values()].sort((a, b) => (a.issue < b.issue ? 1 : -1)).map((fr) => {
  const sf = path.join(DIR.settle, `${fr.issue}.json`), st = fs.existsSync(sf) ? readJSON(sf) : null;
  return { issue: fr.issue, expected_date: fr.expected_draw.date, frozen_at: fr.generated_at, hash: fr.hash, runner: fr.engine.runner, crowd: fr.models.crowd.version,
    settle: st ? st.prize_status : byIssue.has(fr.issue) ? "待结算" : "等待开奖", report: fs.existsSync(path.join(DIR.reports, `${fr.issue}.json`)) };
}), missed: missed.issues };
if (writeIfChanged(path.join(DIR.frozen, "index.json"), index)) changes.push("更新冻结索引");

const regFile = path.join(DIR.models, "registry.json"), oldReg = fs.existsSync(regFile) ? readJSON(regFile) : null;
const blocksNow = trainBlocks(D, N), evNow = envAt(data, N, blocksNow, { noCrowd: true });
const champFam = wf ? wf.champion.family : null;
const registry = {
  schema: 1, generated_at: nowISO,
  policy: [
    "Baseline（基准）：M01 纯随机，以及理论概率。所有策略、所有模型都和它比。",
    "Champion（正式模型）：撞号模型的正式做法，用在少撞号相关的选号上；由事先定好的规则在样本外评估里选出。",
    "Challenger（挑战者）：备选做法，和正式模型一起逐期做前瞻检验，不用于正式冻结。",
    "不因为短期中奖或某几期表现好自动替换正式模型；到了 30/100/200/500 期检查点也只是检查，不代表有效。",
    "换正式模型要人工确认，并在 history 里留记录；回滚 = 把 champion.family 改回旧的那一族。已冻结的记录不受影响（里面记着当时用的版本）。",
    "撞号模型每年重训一次（新一年的第一期冻结前，用上一年的全部开奖）；M14 每 100 期重训一次；都只用当时以前的数据。",
  ],
  baseline: { id: "M01", name: "纯随机基准", version: C.LAB_VERSION },
  champion: wf ? { kind: "撞号模型", family: champFam, status: wf.champion.status, rule: wf.champion.rule, selected_at: wf.generated_at,
    versions: wf.entries.filter((e) => e.family === champFam).map((e) => ({ version: e.version, test_year: e.test_year, trained_through: e.trained_through, n_train: e.n_train, hyper: e.hyper })) } : null,
  challengers: wf ? [
    { kind: "撞号模型", family: "v1-recipe", note: "旧版做法（Ridge λ=1，7 个形状特征），逐年重训，只用来对比", versions: wf.entries.filter((e) => e.family === "v1-recipe").map((e) => e.version) },
    { kind: "撞号模型", family: "catboost", note: "回测里样本外指标最好的树模型；网页里没法逐条复算，暂不上线，只保留离线评估（crowd_eval.json）" },
  ] : [],
  strategies: C.LAB.map((s) => ({ id: s.id, name: s.name, group: s.group, version: C.LAB_VERSION })),
  m14: { rule: "逐号逻辑回归，每 100 期用之前的数据重训一次", current: evNow.blk ? { trained_end: evNow.blk.trained_end, rows: evNow.blk.rows, w_front: evNow.blk.f.map(r6), w_back: evNow.blk.b.map(r6) } : null },
  monitoring: { checkpoints: CHECKPOINTS.map(([n, name]) => ({ n, name })), crowd_degrade_rule: "前瞻 Spearman 的 95% 上限低于回测值 → 报警" },
  history: oldReg && oldReg.history ? oldReg.history : [{ at: nowISO, event: "V2 首次登记", detail: champFam ? `正式撞号模型 ${champFam}（${wf.champion.status}）` : "还没有撞号模型" }],
};
if (oldReg && oldReg.champion && registry.champion && oldReg.champion.family !== registry.champion.family) registry.history.push({ at: nowISO, event: "正式撞号模型变更", detail: `${oldReg.champion.family} → ${registry.champion.family}` });
if (writeIfChanged(regFile, registry)) changes.push("更新模型登记");

let lastDb = null, lastRun = null;
const runlog = path.join(DATA, "runs.jsonl");
if (fs.existsSync(runlog)) {
  const lines = fs.readFileSync(runlog, "utf8").trim().split("\n").filter(Boolean);
  for (let k = lines.length - 1; k >= 0 && (!lastDb || !lastRun); k--) {
    try { const x = JSON.parse(lines[k]); if (x.step === "update_db" && !lastDb) lastDb = x; if (x.step === "run" && !lastRun) lastRun = x; } catch { /* 跳过坏行 */ }
  }
}
const fullMeta = readJSON(path.join(DATA, "draws_full.json"));
const status = {
  schema: 1, generated_at: nowISO,
  data: { last_issue: last[0], last_date: last[1], count: N, fingerprint: data.fingerprint, db_updated_at: fullMeta.generated_at, last_db_run: lastDb ? { time: lastDb.time, added: lastDb.added || [], alert: lastDb.alert || null } : null },
  quality: quality ? { problems: quality.problems.length, pending: quality.pending.length, status_counts: quality.status_counts } : null,
  next: { issue: nxt.issue, date: nxt.date, weekday: C.WD[nxt.wd], draw_time: "21:25", sales_close: "20:00", note: "按每周一、三、六推算，以官方公告为准" },
  freeze, last_settled: settledFinal.length ? settledFinal[settledFinal.length - 1] : null, forward: { periods: nFwd, checkpoint: forward.checkpoint.reached },
  versions: { core: C.CORE_VERSION, lab: C.LAB_VERSION, crowd: wf ? { family: champFam, for_next: data.crowdWF[nxt.date.slice(0, 4)] ? data.crowdWF[nxt.date.slice(0, 4)].version : null } : null, m14_block: evNow.blk ? evNow.blk.trained_end : null },
  alerts,
};
// 状态里会随时间变化的只有冻结状态和报警；没有实质变化就不改文件（避免每小时一次空提交）
if (writeIfChanged(path.join(DATA, "status.json"), status)) changes.push("更新系统状态");
// 运行日志：有变化、或报警和上一次不一样时才记一行（同样的报警不每小时重复记）
if (changes.length || JSON.stringify(alerts) !== JSON.stringify(lastRun ? lastRun.alerts || [] : [])) {
  fs.appendFileSync(runlog, JSON.stringify({ time: nowISO, step: "run", changes, alerts, next: nxt.issue, freeze: freeze.state }) + "\n");
}
console.log(JSON.stringify({ time: nowISO, next: nxt, freeze, changes, alerts }, null, 1));
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changes.length ? "true" : "false"}\n`);
