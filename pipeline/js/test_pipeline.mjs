// 自动流程的模拟测试：在数据副本上（不动真实的 v2/data）用"假装现在是某个时间"把冻结 → 开奖 → 结算 → 复盘走一遍。
// 用的都是真实的历史开奖（把最后几期先拿掉，再一期期放回去），不编造开奖号。
// 用法：node pipeline/js/test_pipeline.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ROOT, readJSON } from "./lab.mjs";

const SRC = path.join(ROOT, "v2", "data"), RUN = path.join(ROOT, "pipeline", "js", "run.mjs");
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(ok ? "通过" : "失败", "·", name, detail ? "· " + JSON.stringify(detail).slice(0, 240) : ""); };
const full0 = readJSON(path.join(SRC, "draws_full.json"));
const idx = (iss) => full0.draws.findIndex((d) => d.issue === iss);

function sandbox(lastIssue, patch = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dlt-pipe-"));
  for (const sub of ["models", "backtest/picks"]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  for (const f of ["rules.json", "calendar.json", "models/crowd_wf.json", "models/crowd_eval.json", "backtest/issues.json"]) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
  for (const f of fs.readdirSync(path.join(SRC, "backtest", "picks"))) fs.copyFileSync(path.join(SRC, "backtest", "picks", f), path.join(dir, "backtest", "picks", f));
  setDB(dir, lastIssue, patch);
  return dir;
}
function setDB(dir, lastIssue, patch = {}) {
  const full = JSON.parse(JSON.stringify(full0));
  full.draws = full.draws.slice(0, idx(lastIssue) + 1);
  if (patch.pending) { const d = full.draws[full.draws.length - 1]; d.check.tiers = "待公布"; d.tiers = d.tiers.map((t, k) => (k < 2 ? [null, null] : t)); }
  full.last = lastIssue; full.count = full.draws.length;
  fs.writeFileSync(path.join(dir, "draws_full.json"), JSON.stringify(full));
  const q = readJSON(path.join(SRC, "quality.json"));
  q.last = lastIssue; q.count = full.draws.length; q.problems = patch.problems || [];
  fs.writeFileSync(path.join(dir, "quality.json"), JSON.stringify(q));
}
function run(dir, now) {
  const out = execFileSync(process.execPath, [RUN, "--now", now], { env: { ...process.env, DLT_DATA_DIR: dir, GITHUB_OUTPUT: "", GITHUB_ACTIONS: "", GITHUB_SHA: "" }, encoding: "utf8" });
  return JSON.parse(out);
}
const ls = (dir, sub) => (fs.existsSync(path.join(dir, sub)) ? fs.readdirSync(path.join(dir, sub)).sort() : []);
const btPick = (key, iss) => { const issues = readJSON(path.join(SRC, "backtest", "issues.json")), i = issues.indexOf(iss); return readJSON(path.join(SRC, "backtest", "picks", `${key}.json`))[i]; };

// ---- 1. 冻结：数据到 26142，假装现在是 12-14 09:00（26143 期 12-15 开奖，停售 20:00）
const A = sandbox("26142");
let r = run(A, "2026-12-14T09:00:00+08:00");
const fr = readJSON(path.join(A, "frozen", "26143.json"));
check("开奖前冻结：生成 26143 期冻结记录，30 组号", r.freeze.state === "已冻结" && fr.picks.length === 30 && fr.input.last_issue === "26142", { state: r.freeze.state, n: fr.picks.length });
const mism = fr.picks.filter((p) => { const s = btPick(`${p.id}_${p.play === "5+3" ? 3 : 2}`, "26143"); return s.split("|")[0] !== p.f.map((x) => String(x).padStart(2, "0")).join("") + p.b.map((x) => String(x).padStart(2, "0")).join(""); });
check("冻结用的代码和回测是同一条：30 组号和回测里 26143 期的号逐组相同", mism.length === 0, mism.slice(0, 3).map((p) => p.id + " " + p.play));
check("冻结记录字段齐全（期号、生成时间、模型名称和版本、输入截止、号码、方式、种子、撞号指数、金额、状态、指纹）",
  ["issue", "generated_at", "engine", "input", "models", "picks", "status", "hash", "settlement", "stake"].every((k) => k in fr) && fr.picks.every((p) => "seed" in p && "crowd_index" in p && "method" in p && "cost" in p), null);
r = run(A, "2026-12-14T10:00:00+08:00");
check("重复运行：没有任何变化，冻结文件还是一份、内容没变", r.changes.length === 0 && ls(A, "frozen").filter((f) => /^\d{5}\.json$/.test(f)).length === 1 && readJSON(path.join(A, "frozen", "26143.json")).hash === fr.hash, r.changes);

// ---- 2. 开奖了，但浮动奖还没公布：先出"待公布"结算，同时冻结下一期 26144
setDB(A, "26143", { pending: true });
r = run(A, "2026-12-15T22:30:00+08:00");
let st = readJSON(path.join(A, "settle", "26143.json"));
check("开奖后浮动奖未公布：先出'待公布'结算，不出复盘", st.prize_status === "待公布" && !fs.existsSync(path.join(A, "reports", "26143.json")), { prize_status: st.prize_status });
check("同一次运行冻结了下一期 26144", r.freeze.issue === "26144" && r.freeze.state === "已冻结", r.freeze);

// ---- 3. 浮动奖公布：换成正式结算，生成复盘；成绩和回测记录的命中、奖金一致
setDB(A, "26143");
r = run(A, "2026-12-16T08:00:00+08:00");
st = readJSON(path.join(A, "settle", "26143.json"));
const rep = fs.existsSync(path.join(A, "reports", "26143.json")) ? readJSON(path.join(A, "reports", "26143.json")) : null;
check("浮动奖公布后：正式结算 + 中文复盘", st.prize_status === "已公布" && rep && rep.text.length >= 6, rep ? rep.text.slice(0, 2) : null);
const bad = st.rows.filter((x) => { const s = btPick(`${x.id}_${x.play === "5+3" ? 3 : 2}`, "26143").split("|"); return s[1] !== `${x.fh}${x.bh}` || Number(s[2]) !== x.prize; });
check("结算和回测一致：30 组号的前区命中、后区命中、奖金和回测记录逐组相同", bad.length === 0, bad.slice(0, 3).map((x) => x.id + x.play));
const fw = readJSON(path.join(A, "forward.json"));
check("前瞻成绩累计 1 期", fw.periods === 1 && fw.strategies.length === 30, { periods: fw.periods });
r = run(A, "2026-12-16T09:00:00+08:00");
check("再跑一次：结算、复盘、冻结都不重复", r.changes.length === 0 && ls(A, "settle").length === 1 && ls(A, "reports").length === 1, r.changes);

// ---- 4. 篡改冻结文件 → 报警
const f44 = path.join(A, "frozen", "26144.json"), j44 = readJSON(f44);
j44.picks[0].f[0] = j44.picks[0].f[0] === 1 ? 2 : 1;
fs.writeFileSync(f44, JSON.stringify(j44, null, 1));
r = run(A, "2026-12-16T10:00:00+08:00");
check("冻结记录被改动：指纹对不上，报'严重'警告", r.alerts.some((a) => a.level === "严重" && a.text.includes("26144")), r.alerts);

// ---- 5. 错过停售时间：不生成、记下来；再跑也不重复记
const B = sandbox("26142");
r = run(B, "2026-12-15T20:30:00+08:00");
check("过了停售时间（20:00）：不再冻结，状态'错过冻结时间'", r.freeze.state === "错过冻结时间" && !fs.existsSync(path.join(B, "frozen", "26143.json")), r.freeze);
run(B, "2026-12-15T21:00:00+08:00");
check("错过的期只记一次", readJSON(path.join(B, "frozen", "missed.json")).issues.length === 1, null);

// ---- 6. 数据检查没过 → 暂停冻结
const Cdir = sandbox("26142", { problems: [{ type: "测试用的问题" }] });
r = run(Cdir, "2026-12-14T09:00:00+08:00");
check("数据检查有问题：暂停冻结并报警", r.freeze.state === "暂停冻结" && !fs.existsSync(path.join(Cdir, "frozen", "26143.json")), r.freeze);

// ---- 7. 撞号模型没按规则重训 → 暂停冻结
const Ddir = sandbox("26142");
const wf = readJSON(path.join(Ddir, "models", "crowd_wf.json"));
for (const e of wf.entries) if (e.test_year === 2026 && e.family === wf.champion.family) e.trained_through = { issue: "25149", date: "2025-12-29" };
fs.writeFileSync(path.join(Ddir, "models", "crowd_wf.json"), JSON.stringify(wf));
r = run(Ddir, "2026-12-14T09:00:00+08:00");
check("撞号模型训练截止不对：暂停冻结", r.freeze.state === "暂停冻结" && /撞号模型/.test(r.freeze.note), r.freeze);

// ---- 8. 已开奖的期不能补生成：数据到 26145，就算把时钟拨回 12-14，也只会冻结 26146
const E = sandbox("26145");
r = run(E, "2026-12-14T09:00:00+08:00");
check("已开奖的期不会补生成：下一期永远在数据库最后一期之后", r.freeze.issue === "26146" && !ls(E, "frozen").some((f) => f < "26146"), r.freeze);

// ---- 9. 跨年：数据只到 25150（2025 年最后一期），2026 年的模型被删掉 → 年度重训 → 和回测用的 2026 年版本逐项相同 → 冻结 2026 年第一期
const F = sandbox("25150");
const wf0 = readJSON(path.join(F, "models", "crowd_wf.json"));
const champFam = wf0.champion.family, orig = {};
for (const e of wf0.entries) if (e.test_year === 2026) orig[e.family] = e;
wf0.entries = wf0.entries.filter((e) => e.test_year !== 2026);
fs.writeFileSync(path.join(F, "models", "crowd_wf.json"), JSON.stringify(wf0));
fs.copyFileSync(path.join(SRC, "models", "crowd_testvec.json"), path.join(F, "models", "crowd_testvec.json"));
r = run(F, "2025-12-31T23:00:00+08:00");
check("跨年：缺 2026 年模型时暂停冻结", r.freeze.state === "暂停冻结" && /缺 2026/.test(r.freeze.note), r.freeze);
const py = execFileSync(process.platform === "win32" ? "python" : "python3", [path.join(ROOT, "pipeline", "py", "crowd_retrain.py"), "--check"],
  { env: { ...process.env, DLT_DATA_DIR: F, PYTHONIOENCODING: "utf-8", GITHUB_OUTPUT: "" }, encoding: "utf8" });
const wf1 = readJSON(path.join(F, "models", "crowd_wf.json"));
const same = (a, b) => ["intercept", "level_last_year", "front", "back", "pattern", "hyper", "trained_through", "n_train"].every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
const re = Object.fromEntries(wf1.entries.filter((e) => e.test_year === 2026).map((e) => [e.family, e]));
check("年度重训：用 2025 年为止的数据重训，正式模型和旧版做法都和回测用的 2026 年版本逐项相同",
  re[champFam] && re["v1-recipe"] && same(re[champFam], orig[champFam]) && same(re["v1-recipe"], orig["v1-recipe"]), py.trim().split("\n").pop().slice(0, 200));
const py2 = execFileSync(process.platform === "win32" ? "python" : "python3", [path.join(ROOT, "pipeline", "py", "crowd_retrain.py"), "--check"],
  { env: { ...process.env, DLT_DATA_DIR: F, PYTHONIOENCODING: "utf-8", GITHUB_OUTPUT: "" }, encoding: "utf8" });
check("年度重训重复运行：不再训练", /不用重训/.test(py2), py2.trim().split("\n").pop().slice(0, 160));
r = run(F, "2026-01-01T09:00:00+08:00");
const f26 = fs.existsSync(path.join(F, "frozen", r.freeze.issue + ".json")) ? readJSON(path.join(F, "frozen", r.freeze.issue + ".json")) : null;
check("重训后冻结 2026 年第一期，用的是重训出来的 2026 年模型", r.freeze.state === "已冻结" && f26 && f26.models.crowd.version === re[champFam].version, { freeze: r.freeze.issue, model: f26 && f26.models.crowd.version });
const mm = f26 ? f26.picks.filter((p) => { const s = btPick(`${p.id}_${p.play === "5+3" ? 3 : 2}`, f26.issue); return s.split("|")[0] !== p.f.map((x) => String(x).padStart(2, "0")).join("") + p.b.map((x) => String(x).padStart(2, "0")).join(""); }) : [1];
check(`跨年冻结的 30 组号和回测里 ${f26 ? f26.issue : "?"} 期的号逐组相同`, mm.length === 0, mm.slice(0, 3).map((p) => p.id + " " + p.play));

for (const d of [A, B, Cdir, Ddir, E, F]) fs.rmSync(d, { recursive: true, force: true });
const out = { generated_at: new Date().toISOString(), kind: "模拟测试（用真实历史开奖重放，没有经历真实的开奖前等待）", passed: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, results };
fs.mkdirSync(path.join(SRC, "tests"), { recursive: true });
fs.writeFileSync(path.join(SRC, "tests", "pipeline_tests.json"), JSON.stringify(out, null, 1));
console.log(`\n合计 ${out.passed} 通过，${out.failed} 失败`);
process.exitCode = out.failed ? 1 : 0;
