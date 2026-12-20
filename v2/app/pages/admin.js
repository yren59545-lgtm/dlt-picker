// 09 系统管理：数据更新、自动运行日志、数据完整性、模型版本、数据源、测试结果、手动同步、本机补充开奖
import { S, C, jsonOr, text, esc, table, tm, toast, store, applyManual, nextInfo, balls, tag, ask } from "../app.js";

const REPO = "https://github.com/yren59545-lgtm/dlt-picker";
export async function render(el) {
  const [status, q, reg, ct, pt, runsTxt, idx] = await Promise.all([jsonOr("status.json", null), jsonOr("quality.json", null), jsonOr("models/registry.json", null), jsonOr("tests/core_tests.json", null), jsonOr("tests/pipeline_tests.json", null), text("runs.jsonl").catch(() => ""), jsonOr("frozen/index.json", { frozen: [], missed: [] })]);
  const runs = runsTxt.trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
  const lastDb = runs.find((r) => r.step === "update_db"), nx = nextInfo(), man = store.get("manual_draws", []) || [];
  const runText = (r) => r.step === "update_db" ? `数据库：${r.added && r.added.length ? `新增 ${r.added.join("、")}` : "没有新开奖"}${r.src500 ? `；500 彩票网 ${r.src500.ok ? `正常（${r.src500.rows} 行）` : "失败"}` : ""}${r.alert ? `；<span class="st-bad">${esc(r.alert)}</span>` : ""}`
    : r.step === "run" ? `冻结/结算：${(r.changes || []).map(esc).join("、") || "没有变化"}${r.alerts && r.alerts.length ? `；<span class="st-bad">${r.alerts.map((a) => esc(a.text)).join("；")}</span>` : ""}`
    : r.step === "crowd_retrain" ? `撞号模型：${esc(r.status)}${r.models ? "：" + r.models.map((m) => esc(m.version)).join("、") : ""}` : esc(JSON.stringify(r).slice(0, 160));
  el.innerHTML = `
  ${status && status.alerts && status.alerts.length ? status.alerts.map((a) => `<div class="alert ${a.level === "严重" ? "bad" : ""}" style="margin-bottom:10px">${esc(a.level)}：${esc(a.text)}</div>`).join("") : `<div class="alert ok" style="margin-bottom:10px">没有异常提醒。</div>`}
  <section class="card">
    <h2>数据更新</h2>
    <dl class="kv"><dt>数据到</dt><dd>${status ? `${status.data.last_issue} 期（${status.data.last_date}），共 ${status.data.count} 期` : "—"}</dd>
    <dt>数据库更新</dt><dd>${status ? tm(status.data.db_updated_at) : "—"}</dd>
    <dt>最近一次数据检查</dt><dd>${lastDb ? `${tm(lastDb.time)}：${runText(lastDb)}` : "—"}</dd>
    <dt>下一期</dt><dd>${nx.issue} 期，${nx.date} ${nx.weekday}；冻结状态：${status && status.freeze ? esc(status.freeze.state) + (status.freeze.note ? `（${esc(status.freeze.note)}）` : "") : "—"}</dd>
    <dt>数据指纹</dt><dd class="mono" style="word-break:break-all">${status ? status.data.fingerprint : "—"}</dd></dl>
    <div class="row" style="margin-top:10px"><a class="btn primary" href="${REPO}/actions/workflows/update.yml" target="_blank" rel="noopener">手动同步（打开 GitHub 运行页面）</a></div>
    <p class="tiny">自动任务在 GitHub 上每小时跑一次（GitHub 的定时常常晚几个小时），不依赖这台电脑开机。要马上同步：打开上面的页面，登录仓库主人的 GitHub 账号，点 Run workflow。网页里不放任何密钥，所以不能直接在这里触发。</p>
  </section>
  <section class="card">
    <h2>自动运行日志 <span class="right small muted">最近 ${Math.min(30, runs.length)} 条有变化或有报警的运行</span></h2>
    ${runs.length ? table(["时间", "内容"], runs.slice(0, 30).map((r) => [tm(r.time), `<div class="wrapcell">${runText(r)}</div>`])) : `<p class="small muted">还没有日志。</p>`}
    <p class="tiny">完整日志在仓库的 v2/data/runs.jsonl；每次运行的详细输出在 GitHub Actions 页面。没有任何变化的运行不记日志，免得每小时一次空提交。</p>
  </section>
  ${q ? `<section class="card">
    <h2>历史数据完整性</h2>
    <div class="stats"><div class="stat"><b>${q.count}</b><span>期（${q.first}–${q.last}）</span></div><div class="stat"><b class="${q.problems.length ? "st-bad" : "st-good"}">${q.problems.length}</b><span>个数据问题</span></div><div class="stat"><b>${q.status_counts["已核对"] || 0}</b><span>期多来源一致</span></div><div class="stat"><b>${q.pending.length}</b><span>期有金额待确认</span></div></div>
    <p class="small" style="margin-top:8px">自动检查：${q.checks.map(esc).join("；")}。</p>
    ${q.problems.length ? table(["问题"], q.problems.map((p) => [esc(JSON.stringify(p))])) : ""}
    <details><summary>每年期数</summary>${table(Object.keys(q.issues_per_year), [Object.values(q.issues_per_year)])}</details>
    <details><summary>超过 5 天没开奖的 ${q.long_gaps.length} 段（休市）</summary>${table(["从", "到", { t: "间隔天数", r: 1 }, "原因"], q.long_gaps.map((g) => [`${g.from}（${g.from_date}）`, `${g.to}（${g.to_date}）`, g.days, esc(g.when)]))}</details>
    <details><summary>${q.pending.length} 期金额待确认（号码都已核对）</summary>${table(["期号", "说明"], q.pending.map((p) => [p.issue, `<div class="wrapcell">${(p.notes || []).map(esc).join("<br>")}</div>`]))}</details>
    <details><summary>规则时期</summary>${table(["时期", "第一期", "最后一期", { t: "期数", r: 1 }], Object.entries(q.eras).map(([k, v]) => [k, v.first, v.last || "至今", v.n]))}</details>
    <p class="tiny">拿不到的数据：${q.unavailable.map(esc).join("；")}。号码有两个以上来源一致才收录；金额对不上又无法裁决的标"待确认"，不编造。</p>
  </section>` : ""}
  <section class="card">
    <h2>数据源</h2>
    ${table(["来源", "用途", "状态"], [
      ["乐彩网（17500.cn）全量文件和单期页", "号码、销售额、奖池、各奖级（2007 年起）", "robots 允许；新开奖第二来源"],
      ["500 彩票网历史页", "最近 30 期号码和金额，每小时核对", lastDb && lastDb.src500 ? (lastDb.src500.ok ? `<span class="st-good">正常</span>（${tm(lastDb.time)}）` : `<span class="st-bad">失败</span>`) : "—"],
      ["网易彩票单期页", "2020 年起逐期核对号码和奖级", "robots 允许；新开奖第一来源"],
      ["中国体彩官网接口", "—", "拒绝自动访问（返回 567），不绕过；以官方公告为准"]])}
  </section>
  ${reg ? `<section class="card">
    <h2>模型版本</h2>
    <dl class="kv"><dt>基准</dt><dd>${esc(reg.baseline.id)} ${esc(reg.baseline.name)}（${esc(reg.baseline.version)}）</dd>
    <dt>正式撞号模型</dt><dd>${reg.champion ? `${esc(reg.champion.family)}：${esc(reg.champion.status)}` : "—"}</dd>
    <dt>挑战者</dt><dd>${reg.challengers.map((c) => `${esc(c.family)}（${esc(c.note)}）`).join("<br>")}</dd>
    <dt>多特征模型</dt><dd>${esc(reg.m14.rule)}；当前训练到第 ${reg.m14.current ? reg.m14.current.trained_end : "—"} 期</dd></dl>
    <details><summary>正式撞号模型各年份版本</summary>${reg.champion ? table(["版本", "给哪一年用", "训练到", { t: "训练期数", r: 1 }, "超参数"], reg.champion.versions.map((v) => [esc(v.version), v.test_year, esc(v.trained_through.issue), v.n_train, esc(JSON.stringify(v.hyper))])) : ""}</details>
    <details><summary>规则</summary><ul class="small">${reg.policy.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></details>
    <details><summary>变更记录</summary>${table(["时间", "事件", "说明"], reg.history.map((h) => [tm(h.at), esc(h.event), esc(h.detail)]))}</details>
  </section>` : ""}
  <section class="card">
    <h2>测试结果</h2>
    ${[[ct, "核心测试（概率、结算、未来数据泄漏、确定性、JS 和 Python 一致）"], [pt, "自动流程模拟测试（冻结、结算、复盘、幂等、跨年重训）"]].map(([t, name]) => t ? `<details><summary>${name}：${t.passed} 通过，${t.failed} 失败（${tm(t.generated_at)}）</summary>${table(["", "项目"], t.results.map((r) => [r.ok ? `<span class="st-good">通过</span>` : `<span class="st-bad">失败</span>`, `<div class="wrapcell">${esc(r.name)}</div>`]))}</details>` : `<p class="small muted">${name}：没有结果</p>`).join("")}
    <p class="tiny">自动流程目前是"模拟测试通过、等待真实开奖验证"：第一期真实冻结的是 ${idx.frozen.length ? idx.frozen[idx.frozen.length - 1].issue : nx.issue} 期，要等它开奖并自动结算后才算经过真实验证。</p>
  </section>
  <section class="card">
    <h2>补充新开奖（只在本机）</h2>
    <p class="small">官方数据还没更新时，可以先手动补上最新一期，用来推算下一期、核对我的记录。只存在这台设备上，标着"${tag("manual")}"；官方数据一到就自动改用官方的。不会影响开奖前冻结的记录。</p>
    <div class="row"><input id="aIssue" placeholder="期号" style="width:90px" value="${nx.issue}" inputmode="numeric"><input id="aDate" type="date" value="${nx.date}"><input id="aNums" placeholder="01 05 12 23 30 + 02 08" style="flex:1;min-width:200px"><button data-act="addDraw" class="primary">加入并重算</button></div>
    ${man.length ? `<div class="list" style="margin-top:8px">${man.map((d) => `<div class="pickrow"><span class="lbl">${esc(d[0])} · ${esc(d[1])}</span>${balls(d.slice(2, 7), d.slice(7, 9), { small: true })}${S.manualUsed.some((x) => x[0] === d[0]) ? tag("manual") : `<span class="tiny">（官方已有或不连续，没用上）</span>`}</div>`).join("")}</div><div class="row" style="margin-top:8px"><button data-act="clearDraws" class="danger">清除补充的数据</button></div>` : ""}
  </section>`;
  el.onclick = async (e) => {
    const a = e.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "addDraw") {
      const iss = document.getElementById("aIssue").value.trim(), date = document.getElementById("aDate").value, p = C.parsePick(document.getElementById("aNums").value, 2, 2);
      if (iss !== nx.issue) { toast(`只能补紧接着的下一期 ${nx.issue}`); return; }
      if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast("号码或日期不对：前区 5 个 + 后区 2 个"); return; }
      const list = (store.get("manual_draws", []) || []).filter((d) => d[0] !== iss);
      list.push([iss, date, ...p.f, ...p.b]); store.set("manual_draws", list); applyManual();
      document.getElementById("sync").textContent = `数据到 ${S.D[S.N - 1][0]} 期${S.manualUsed.length ? "（含手动补充）" : ""}`;
      toast("已加入，各页面按新数据重算"); render(el);
    } else if (a.dataset.act === "clearDraws") {
      if (!(await ask("清除本机手动补充的开奖？", "清除"))) return;
      store.del("manual_draws"); applyManual();
      document.getElementById("sync").textContent = `数据到 ${S.D[S.N - 1][0]} 期`;
      toast("已清除"); render(el);
    }
  };
}
