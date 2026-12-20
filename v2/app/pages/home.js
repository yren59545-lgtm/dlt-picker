// 01 首页总览
import { S, C, jsonOr, balls, tag, tm, pct, nextInfo, lastDraw, fOf, bOf, countdown, every, esc, wdOf, pickText } from "../app.js";

export async function render(el) {
  const [status, idx, fwd, sum] = await Promise.all([jsonOr("status.json", null), jsonOr("frozen/index.json", { frozen: [], missed: [] }), jsonOr("forward.json", null), jsonOr("backtest/summary.json", null)]);
  const last = lastDraw(), nx = nextInfo(), manual = S.manualUsed.some((d) => d[0] === last[0]);
  const fz = idx.frozen.find((x) => x.issue === nx.issue), missed = (idx.missed || []).find((x) => x.issue === nx.issue);
  const lastRepIssue = status && status.last_settled, rep = lastRepIssue ? await jsonOr(`reports/${lastRepIssue}.json`, null) : null;
  const alerts = (status && status.alerts) || [];
  let freezeHTML;
  if (fz) freezeHTML = `${tag("frozen")} 已在 ${tm(fz.frozen_at)} 冻结 30 组号（${esc(fz.runner)}），指纹 <span class="mono">${fz.hash.slice(0, 12)}…</span> · <a href="#/review?issue=${fz.issue}">看这 30 组号</a>`;
  else if (missed) freezeHTML = `<span class="st-bad">没有冻结：这一期错过了停售前的冻结时间，不会补生成。</span>`;
  else if (status && status.freeze && status.freeze.issue === nx.issue) freezeHTML = `<span class="st-warn">${esc(status.freeze.state)}</span>${status.freeze.note ? `：${esc(status.freeze.note)}` : ""}`;
  else freezeHTML = `<span class="muted">还没冻结。自动任务查到上一期开奖后，会在停售前冻结这一期的号。</span>`;

  const sig = sum ? sum.tests.rows.filter((r) => r.pHolm < sum.tests.alpha) : [];
  const fwdN = fwd ? fwd.periods : 0;
  el.innerHTML = `
  ${alerts.map((a) => `<div class="alert ${a.level === "严重" ? "bad" : ""}" style="margin-bottom:10px">${esc(a.level)}：${esc(a.text)}</div>`).join("")}
  ${S.manualConflicts.length ? `<div class="alert bad" style="margin-bottom:10px">你手动补充的 ${S.manualConflicts.map((c) => c.manual[0]).join("、")} 期和官方数据不一样，已改用官方数据。可以到<a href="#/admin">系统管理</a>清掉手动补充的数据。</div>` : ""}
  <div class="grid2">
    <section class="card">
      <h2>最新开奖 ${manual ? tag("manual") : ""}<span class="right small muted">${last[0]} 期 · ${last[1]} ${wdOf(last[1])}</span></h2>
      <div class="big">${balls(fOf(last), bOf(last))}</div>
      <p class="small muted">${rep && rep.issue === last[0] ? `<a href="#/review?issue=${last[0]}">看这一期的复盘</a> · ` : ""}<a href="#/history">全部历史开奖</a></p>
    </section>
    <section class="card">
      <h2>下一期 <span class="right small muted">${nx.issue} 期 · ${nx.date} ${nx.weekday}</span></h2>
      <div class="row between"><div><div class="tiny">离停售（20:00）</div><div class="count" id="cd1">—</div></div><div style="text-align:right"><div class="tiny">离开奖（21:25）</div><div class="count" id="cd2">—</div></div></div>
      <p class="small">${freezeHTML}</p>
      <p class="tiny">开奖日按每周一、三、六推算，春节、国庆等休市以官方公告为准。时间都是北京时间。</p>
    </section>
  </div>
  <section class="card">
    <h2>数据和模型</h2>
    <div class="stats">
      <div class="stat"><b>${S.official.length}</b><span>历史开奖期数（${S.official[0][0]}–${S.official[S.official.length - 1][0]}）</span></div>
      <div class="stat"><b>${status && status.quality ? status.quality.problems : "—"}</b><span>数据检查问题（待确认 ${status && status.quality ? status.quality.pending : "—"} 期的金额，号码都已核对）</span></div>
      <div class="stat"><b>${status ? tm(status.data.db_updated_at).slice(5) : "—"}</b><span>数据库更新时间</span></div>
      <div class="stat"><b>${status ? tm(status.generated_at).slice(5) : "—"}</b><span>自动流程最近一次有变化</span></div>
    </div>
    <p class="small" style="margin-top:10px">版本：选号引擎 ${C.CORE_VERSION} · 策略 ${C.LAB_VERSION} · 撞号模型 ${status && status.versions.crowd ? esc(status.versions.crowd.for_next || "缺") : "—"} · 多特征模型训练到第 ${status ? status.versions.m14_block : "—"} 期 · <a href="#/admin">系统管理</a></p>
  </section>
  <div class="grid2">
    <section class="card">
      <h2>最近复盘 ${tag("frozen")}</h2>
      ${rep ? `<p class="small">${esc(rep.text[0])}</p><p class="small">${esc(rep.text[1])}</p>
        <p class="small">5+3 奖金最多的：${rep.rank["5+3"].slice(0, 3).map((r) => `${r.id} ${esc(r.name)} ${r.prize} 元`).join("、")}</p>
        <p class="small"><a href="#/review?issue=${rep.issue}">看完整复盘</a></p>`
        : `<p class="small muted">还没有开奖前冻结过、并且已经开奖结算的期。${idx.frozen.length ? `已冻结的最早一期是 ${idx.frozen[idx.frozen.length - 1].issue} 期，开奖并公布奖金后会自动结算、出复盘。` : ""}</p>`}
    </section>
    <section class="card">
      <h2>真实开奖前冻结的实验</h2>
      <p class="small">已结算 <b>${fwdN}</b> 期。检查点：${(fwd ? fwd.checkpoint.all : [{ n: 30, name: "初步检查" }, { n: 100, name: "稳定性检查" }, { n: 200, name: "长期检查" }, { n: 500, name: "进一步验证" }]).map((c) => `${c.n} 期${c.name}${fwdN >= c.n ? " ✓" : ""}`).join(" · ")}</p>
      <p class="tiny">到了检查点也只是样本够看一看，不代表哪个策略有效。所有策略都和纯随机基准比，并做多重检验校正。</p>
      <p class="small"><a href="#/lab">看策略排行</a></p>
    </section>
  </div>
  ${sum ? `<section class="card">
    <h2>历史模拟（回测）现在的结果 ${tag("sim")}</h2>
    <p class="small">${sum.window.from}–${sum.window.to} 期，共 ${sum.window.periods} 期；15 个策略 × 5+2 / 5+3 各算一遍，共 ${sum.tests.m} 项检验，用 Holm 方法做多重检验校正。</p>
    <p class="small">校正后和纯随机差别显著的：${sig.length ? sig.map((r) => `${r.id}（${r.play === 3 ? "5+3" : "5+2"}）${esc(r.test)}，校正后 p = ${r.pHolm.toFixed(3)}`).join("；") : "没有"}。</p>
    <p class="tiny">显著只说明这个差别不太像偶然，不说明对以后有用；按 2013-08-26 前后分开的结果见<a href="#/lab">策略排行</a>。判断有没有用，要看开奖前冻结的成绩。</p>
  </section>` : ""}
  <section class="card">
    <h2>四种号码怎么区分</h2>
    <div class="stack small">
      <div>${tag("sim")} 用历史开奖回头算的，每期只用当时以前的数据，但不是开奖前真的冻结过。</div>
      <div>${tag("frozen")} 开奖前生成、封存的号，封存后不能改，文件指纹公开可查。</div>
      <div>${tag("mine")} 你自己录入或保存的号，只存在这台设备的浏览器里，不上传。</div>
      <div>${tag("next")} 给还没开奖的下一期推算的号，只是模拟。</div>
    </div>
  </section>`;
  const tick = () => {
    const now = Date.now(), a = document.getElementById("cd1"), b = document.getElementById("cd2");
    if (!a) return;
    a.textContent = countdown(nx.closeAt - now); b.textContent = countdown(nx.drawAt - now);
  };
  tick(); every(1000, tick);
}
export { pickText };
