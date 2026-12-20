// 07 开奖复盘：开奖前冻结记录（号码、结算、复盘、模型版本）和历史模拟逐期查看，两者分开显示
import { S, C, json, jsonOr, balls, tag, esc, table, tm, yuan, fx, setParams, fOf, bOf, nextInfo, copy, pickText, dataURL } from "../app.js";

export async function render(el, params) {
  const idx = await jsonOr("frozen/index.json", { frozen: [], missed: [] });
  const nx = nextInfo(), issue = params.get("issue") || (idx.frozen[0] && idx.frozen[0].issue) || "", mode = params.get("mode") || "frozen";
  let detail = "";
  if (mode === "frozen" && issue) {
    const ent = idx.frozen.find((f) => f.issue === issue);
    const [fr, st, rep] = ent ? await Promise.all([jsonOr(`frozen/${issue}.json`, null), ent.settle === "等待开奖" ? null : jsonOr(`settle/${issue}.json`, null), ent.report ? jsonOr(`reports/${issue}.json`, null) : null]) : [null, null, null];
    if (!fr) detail = `<section class="card"><p class="small muted">${esc(issue)} 期没有开奖前冻结记录${idx.missed.some((m) => m.issue === issue) ? "（错过了冻结时间，不会补生成）" : ""}。可以切到"历史模拟"看这一期。</p></section>`;
    else {
      const byKey = new Map((st ? st.rows : []).map((r) => [`${r.id}|${r.play}`, r]));
      const draw = st ? st.draw : null;
      detail = `<section class="card">
        <h2>${fr.issue} 期 ${tag("frozen")}<span class="right small muted">${st ? `${st.prize_status === "已公布" ? "已结算" : "开奖了，浮动奖待公布"}` : "等待开奖"}</span></h2>
        <dl class="kv"><dt>冻结时间</dt><dd>${tm(fr.generated_at)}（${esc(fr.engine.runner)}${fr.engine.commit ? `，代码 ${esc(fr.engine.commit.slice(0, 7))}` : ""}）</dd>
        <dt>预计开奖</dt><dd>${fr.expected_draw.date} ${esc(fr.expected_draw.weekday)} 21:25（20:00 停售）</dd>
        <dt>输入数据</dt><dd>${fr.input.last_issue} 期为止共 ${fr.input.count} 期，数据指纹 <span class="mono">${fr.input.fingerprint.slice(0, 16)}…</span></dd>
        <dt>模型版本</dt><dd>引擎 ${esc(fr.engine.core)} · 策略 ${esc(fr.engine.lab)} · 撞号 ${esc(fr.models.crowd.version)}（训练到 ${esc(fr.models.crowd.trained_through.issue)}）· 多特征模型训练到第 ${fr.models.m14.trained_end} 期</dd>
        <dt>记录指纹</dt><dd class="mono" style="word-break:break-all">${fr.hash}</dd></dl>
        ${draw ? `<p style="margin-top:8px">开奖号码：${balls(draw.f, draw.b)}</p>` : ""}
        ${["5+3", "5+2"].map((play) => `<h3>${play}（每组 ${play === "5+3" ? 6 : 2} 元，模拟）</h3>` + table(["策略", "号码", { t: "撞号指数", r: 1 }, ...(st ? ["命中", "奖级", { t: "奖金", r: 1 }] : [])], fr.picks.filter((p) => p.play === play).map((p) => {
          const r = byKey.get(`${p.id}|${play}`);
          return [`${p.id} ${esc(p.name)}`, balls(p.f, p.b, { small: true, hitF: r ? r.hitF : [], hitB: r ? r.hitB : [], mark: !!r }), fx(p.crowd_index, 2), ...(st ? [`${r.fh}+${r.bh}`, r.bets.filter((b) => b.tier).map((b) => b.tier + (b.known ? "" : "（金额待公布）")).join("、") || "—", yuan(r.prize)] : [])];
        }))).join("")}
        <div class="row" style="margin-top:8px"><button data-act="copy">复制全部号码</button><a class="btn" href="${dataURL(`frozen/${fr.issue}.json`)}" download>下载冻结文件（原样）</a></div>
        <p class="tiny">冻结文件生成后不再改动：文件里的 hash 是对其余内容算的 SHA-256，改动任何一个字都会对不上，自动流程每次运行都会检查。</p>
      </section>
      ${rep ? `<section class="card report"><h2>复盘报告</h2>${rep.text.map((t) => `<p class="small">${esc(t)}</p>`).join("")}</section>` : st ? `<section class="card"><p class="small muted">浮动奖公布、正式结算后自动出复盘报告。</p></section>` : ""}`;
    }
  }
  if (mode === "sim") {
    const issues = await json("backtest/issues.json"), q = params.get("issue") && issues.includes(params.get("issue")) ? params.get("issue") : issues[issues.length - 1], i = issues.indexOf(q), di = S.D.findIndex((d) => d[0] === q);
    const all = await Promise.all(C.LAB.flatMap((s) => [3, 2].map((nb) => json(`backtest/picks/${s.id}_${nb}.json`).then((a) => [s, nb, a[i]]))));
    const W = S.D[di];
    detail = `<section class="card">
      <h2>${q} 期 ${tag("sim")}<span class="right small muted">${W ? W[1] : ""}</span></h2>
      <p class="small">开奖号码：${W ? balls(fOf(W), bOf(W)) : "—"}</p>
      <div class="row"><input id="simIssue" placeholder="期号，如 19066" style="width:140px" inputmode="numeric" value="${q}"><button data-act="sim">看这一期</button></div>
      ${["5+3", "5+2"].map((play) => `<h3>${play}</h3>` + table(["策略", "号码", "命中", { t: "奖金", r: 1 }], all.filter(([, nb]) => (nb === 3) === (play === "5+3")).map(([s, , line]) => {
        const [nums, hits, prize] = line.split("|"), n = nums.match(/\d\d/g).map(Number), p = { f: n.slice(0, 5), b: n.slice(5) };
        return [`${s.id} ${esc(s.name)}`, balls(p.f, p.b, { small: true, hitF: W ? p.f.filter((x) => fOf(W).includes(x)) : [], hitB: W ? p.b.filter((x) => bOf(W).includes(x)) : [], mark: true }), `${hits[0]}+${hits[1]}`, yuan(+prize)];
      }))).join("")}
      <p class="tiny">历史模拟：用 walk-forward 回测回头算的号（每期只用当时以前的数据），不是开奖前真的冻结过；可以用来对照，不能当成真实预测成绩。</p>
    </section>`;
  }
  el.innerHTML = `
  <section class="card">
    <h2>开奖复盘 <span class="right">${`<div class="seg" data-seg="mode"><button data-v="frozen" class="${mode === "frozen" ? "on" : ""}">开奖前冻结</button><button data-v="sim" class="${mode === "sim" ? "on" : ""}">历史模拟</button></div>`}</span></h2>
    ${mode === "frozen" ? (idx.frozen.length ? table(["期号", "预计开奖", "冻结时间", "运行在", "撞号模型", "状态", "复盘"], idx.frozen.map((f) => ({ attrs: `class="click${f.issue === issue ? " sel" : ""}" data-issue="${f.issue}"`, cells: [f.issue, f.expected_date, tm(f.frozen_at), esc(f.runner), esc(f.crowd), esc(f.settle), f.report ? "有" : "—"] })))
      : `<p class="small muted">还没有冻结记录。下一期 ${nx.issue} 会在停售前自动冻结。</p>`) + (idx.missed.length ? `<p class="tiny">错过冻结时间的期：${idx.missed.map((m) => m.issue).join("、")}（不补生成）。</p>` : "") : `<p class="tiny">历史模拟可以看 ${S.official.length > 0 ? "2010 年以来" : ""}任意一期 15 个策略的号和命中情况。</p>`}
  </section>
  ${detail}`;
  el.onclick = async (e) => {
    const sb = e.target.closest("[data-seg] button");
    if (sb) { const p = { mode: sb.dataset.v }; setParams(p); render(el, new URLSearchParams(p)); return; }
    const tr = e.target.closest("tr[data-issue]");
    if (tr) { const p = { mode: "frozen", issue: tr.dataset.issue }; setParams(p); render(el, new URLSearchParams(p)); return; }
    const a = e.target.closest("[data-act]");
    if (a && a.dataset.act === "sim") { const p = { mode: "sim", issue: document.getElementById("simIssue").value.trim() }; setParams(p); render(el, new URLSearchParams(p)); }
    if (a && a.dataset.act === "copy") { const fr = await json(`frozen/${issue}.json`); copy(fr.picks.map((p) => `${p.id} ${p.name} ${p.play}：${pickText(p)}`).join("\n")); }
  };
}
