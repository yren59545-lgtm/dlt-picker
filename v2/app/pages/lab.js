// 06 策略排行：15 个策略 × 5+2 / 5+3 的历史模拟（walk-forward）成绩、真实开奖前冻结成绩、随机基准、多重检验
import { S, C, jsonOr, balls, tag, esc, seg, table, pct, fx, pv, yuan, setParams, nextInfo } from "../app.js";
import { box, bars } from "../charts.js";

const SORTS = [["id", "按编号"], ["meanF", "前区平均命中"], ["ret", "返奖率"], ["pFixedMC", "固定奖 p 值"]];
export async function render(el, params) {
  const [sum, fwd] = await Promise.all([jsonOr("backtest/summary.json", null), jsonOr("forward.json", null)]);
  if (!sum) { el.innerHTML = `<section class="card"><p>还没有回测结果。</p></section>`; return; }
  const nb = params.get("play") === "2" ? 2 : 3, play = nb === 3 ? "5+3" : "5+2", sort = SORTS.some((s) => s[0] === params.get("sort")) ? params.get("sort") : "id", sel = params.get("id") || "";
  const nx = nextInfo(), frNext = await jsonOr("frozen/index.json", { frozen: [] }).then((ix) => (ix.frozen.some((x) => x.issue === nx.issue) ? jsonOr(`frozen/${nx.issue}.json`, null) : null));
  const rows = sum.strategies.filter((s) => s.nb === nb), holm = new Map(sum.tests.rows.map((r) => [`${r.id}|${r.play}|${r.test}`, r.pHolm]));
  const H = (id, t) => holm.get(`${id}|${nb}|${t}`);
  const sorted = rows.slice().sort((a, b) => (sort === "id" ? (a.id < b.id ? -1 : 1) : sort === "pFixedMC" ? a.stats.pFixedMC - b.stats.pFixedMC : b.stats[sort] - a.stats[sort]));
  const seeds = sum.seeds[play], nul = sum.null[play], th = sum.theory;
  const s0 = rows.find((r) => r.id === sel);
  const fwdRows = fwd ? fwd.strategies.filter((s) => s.play === play) : [];
  const sig = sum.tests.rows.filter((r) => r.pHolm < sum.tests.alpha);

  el.innerHTML = `
  <section class="card">
    <h2>策略排行 <span class="right">${seg("play", [[3, "5+3 复式"], [2, "5+2 单式"]], nb)}</span></h2>
    <div class="row">${seg("sort", SORTS, sort)}</div>
    <p class="tiny">默认按编号排，不把成绩好的挪到前面；15 个策略全部列出。每期每个策略一组号（5+3 = 3 注 6 元，5+2 = 1 注 2 元），投入完全一样，可以直接比。</p>
  </section>
  <section class="card">
    <h2>历史模拟 ${tag("sim")}<span class="right tiny">${sum.window.from}–${sum.window.to} · ${sum.window.periods} 期 · 引擎 ${esc(sum.engine.core)}</span></h2>
    ${table(["策略", { t: "投入", r: 1 }, { t: "奖金", r: 1 }, { t: "返奖率", r: 1 }, { t: "去掉最大一笔", r: 1 }, { t: "前区平均中", r: 1 }, { t: "p（校正后）", r: 1 }, { t: "后区平均中", r: 1 }, { t: "固定奖 p（校正后）", r: 1 }, { t: "最长不中", r: 1 }, { t: "最大回撤", r: 1 }],
      sorted.map((s) => { const t = s.stats; return { attrs: `class="click${s.id === sel ? " sel" : ""}" data-id="${s.id}"`, cells: [`${s.id} ${esc(s.name)}`, yuan(t.cost), yuan(t.prize), pct(t.ret), pct(t.retExMax), fx(t.meanF, 4), `${pv(t.pF)}（${pv(H(s.id, "前区命中均值"))}）`, fx(t.meanB, 4), `${pv(t.pFixedMC)}（${pv(H(s.id, "固定奖奖金（蒙特卡洛）"))}）`, `${t.longestLosing} 期`, yuan(t.maxDrawdown)] }; }))}
    <p class="tiny">点一行看详情。纯随机时：前区平均中 ${fx(th.front_mean, 4)} 个、后区 ${fx(th.back_mean[play], 4)} 个；20 个随机种子跑出来的前区平均在 ${fx(seeds.meanF.min, 4)}–${fx(seeds.meanF.max, 4)} 之间；按真实规则和奖金模拟 ${sum.null.sims.toLocaleString()} 遍，纯随机的固定奖返奖率 95% 落在 ${pct(nul.retFixed[0])}–${pct(nul.retFixed[2])}。</p>
    <p class="tiny">返奖率含浮动奖（当期有人中时按实际单注奖金算）；"去掉最大一笔"能看出成绩是不是靠一次大奖撑起来的。括号里是对全部 ${sum.tests.m} 项检验做 Holm 多重检验校正后的 p 值。</p>
  </section>
  ${s0 ? (() => {
    const t = s0.stats, fhT = C.PF, bhT = C.PB[nb];
    return `<section class="card" id="labDetail">
    <h2>${s0.id} ${esc(s0.name)} · ${play} ${tag("sim")}</h2>
    <p class="small">${esc(s0.desc)}</p>
    <div class="stats"><div class="stat"><b>${t.periods}</b><span>期 · ${t.bets} 注</span></div><div class="stat"><b>${pct(t.ret)}</b><span>返奖率（随机期望约 ${pct(t.retAllExp)}）</span></div><div class="stat"><b>${yuan(t.pnl)}</b><span>累计盈亏（模拟）</span></div><div class="stat"><b>${pct(t.anyRate)}</b><span>中任意奖的期（随机 ${pct(t.anyRateExp)}）</span></div></div>
    ${box(bars({ labels: ["0", "1", "2", "3", "4", "5"], values: t.fhDist, ref: null, tip: (i, v) => `前区中 ${i} 个：${v} 期（${pct(v / t.periods)}）\n纯随机 ${pct(fhT[i], 2)}`, height: 140, aria: "前区命中分布" }),
      table(["前区中几个", { t: "期数", r: 1 }, { t: "占比", r: 1 }, { t: "纯随机", r: 1 }], t.fhDist.map((v, i) => [i, v, pct(v / t.periods, 2), pct(fhT[i], 2)])), { title: "前区命中 0–5 个的分布" })}
    ${table(["后区中几个", { t: "期数", r: 1 }, { t: "占比", r: 1 }, { t: "纯随机", r: 1 }], t.bhDist.map((v, i) => [i, v, pct(v / t.periods, 2), pct(bhT[i], 2)]))}
    <h3>前后区联合命中（期数）</h3>
    ${table(["前区 \\ 后区", ...t.joint[0].map((_, j) => ({ t: `后区中 ${j}`, r: 1 }))], t.joint.map((r, i) => [`前区中 ${i}`, ...r]))}
    <h3>各奖级中奖注次（按当期规则）</h3>
    ${Object.keys(t.tiers).length ? table(["规则时期 | 奖级", { t: "注次", r: 1 }], Object.entries(t.tiers).map(([k, v]) => [esc(k.replace("|", " · ")), v])) : `<p class="small muted">没中过奖。</p>`}
    <p class="small">最大一笔 ${yuan(t.maxPrize)}${t.maxPrizeIssue ? `（${t.maxPrizeIssue} 期）` : ""}；最长连续 ${t.longestLosing} 期不中（到 ${t.longestLosingEnd} 期）；最大回撤 ${yuan(t.maxDrawdown)}。${t.floatingHits.length ? `中过浮动奖：${t.floatingHits.map((h) => `${h.issue} ${esc(h.tier)} ${yuan(h.amount)}`).join("、")}。` : ""}${t.floatingUnknown ? `有 ${t.floatingUnknown} 注中的浮动奖当期没人中、金额不明，按 0 计。` : ""}</p>
    <p class="small">前区平均中 ${fx(t.meanF, 4)}（95% 区间 ${fx(t.meanFCI[0], 4)}–${fx(t.meanFCI[1], 4)}），纯随机 ${fx(t.h0MeanF, 4)}；后区 ${fx(t.meanB, 4)}（${fx(t.meanBCI[0], 4)}–${fx(t.meanBCI[1], 4)}）。固定奖返奖率 ${pct(t.retFixed)}（95% 区间 ${pct(t.retFixedCI[0])}–${pct(t.retFixedCI[1])}），蒙特卡洛 p = ${pv(t.pFixedMC)}。</p>
    ${table(["规则时期", { t: "期数", r: 1 }, { t: "投入", r: 1 }, { t: "奖金", r: 1 }, { t: "返奖率", r: 1 }, { t: "随机期望", r: 1 }, { t: "前区平均中", r: 1 }], Object.entries(t.eras).map(([k, v]) => [k, v.n, yuan(v.cost), yuan(v.prize), pct(v.ret), pct(v.retFixedExp), fx(v.meanF, 4)]))}
    <p class="small">按 ${sum.regime_split} 前后分开：之前 ${s0.regime.before.periods} 期前区平均中 ${fx(s0.regime.before.meanF, 4)}（z = ${fx(s0.regime.before.z, 2)}），之后 ${s0.regime.after.periods} 期 ${fx(s0.regime.after.meanF, 4)}（z = ${fx(s0.regime.after.z, 2)}，p = ${pv(s0.regime.after.p)}）。</p>
    <p class="tiny">${esc(sum.regime_note)}</p>
  </section>`; })() : ""}
  <section class="card">
    <h2>真实开奖前冻结的成绩 ${tag("frozen")}</h2>
    ${fwdRows.length ? table(["策略", { t: "期数", r: 1 }, { t: "投入", r: 1 }, { t: "奖金", r: 1 }, { t: "返奖率", r: 1 }, { t: "前区平均中", r: 1 }, { t: "p（校正后）", r: 1 }, { t: "后区平均中", r: 1 }], fwdRows.map((a) => { const hh = fwd.holm ? fwd.holm.find((x) => x.id === a.id && x.play === a.play) : null; return [`${a.id} ${esc(a.name)}`, a.periods, yuan(a.cost), yuan(a.prize), pct(a.ret), fx(a.meanF, 3), `${pv(a.pF)}（${hh ? pv(hh.pF) : "—"}）`, fx(a.meanB, 3)]; }))
      : `<p class="small muted">还没有已开奖结算的冻结期（V2 从 ${frNext ? frNext.issue : nx.issue} 期开始冻结）。</p>`}
    <p class="tiny">检查点 30 / 100 / 200 / 500 期：${fwd ? `已结算 ${fwd.periods} 期` : "—"}。真实冻结的成绩和上面的历史模拟分开算；正式模型不会因为短期中奖而更换。</p>
  </section>
  <section class="card">
    <h2>下一期 ${nx.issue} 各策略的号 ${frNext ? tag("frozen") : tag("next")}</h2>
    ${frNext ? `<div class="list">${frNext.picks.filter((p) => p.play === play).map((p) => `<div class="pickrow"><span class="lbl">${p.id} ${esc(p.name)}</span>${balls(p.f, p.b, { small: true })}</div>`).join("")}</div>` : `<p class="small muted">还没冻结。</p>`}
  </section>
  <section class="card">
    <h2>多重检验</h2>
    <p class="small">${sum.tests.m} 项检验（15 个策略 × 2 种玩法 × 前区命中、后区命中、固定奖奖金），Holm 校正后 p &lt; ${sum.tests.alpha} 的：${sig.length ? sig.map((r) => `${r.id}（${r.play === 3 ? "5+3" : "5+2"}）${esc(r.test)} ${pv(r.pHolm)}`).join("；") : "没有"}。</p>
    <details><summary>全部 ${sum.tests.m} 项</summary>${table(["策略", "玩法", "检验", { t: "p", r: 1 }, { t: "Holm 校正后", r: 1 }], sum.tests.rows.map((r) => [r.id, r.play === 3 ? "5+3" : "5+2", esc(r.test), pv(r.p), pv(r.pHolm)]))}</details>
    <p class="tiny">未来数据泄漏审计：${sum.leakage.audit} 处（每期用的模型训练截止都早于这一期）。</p>
  </section>`;
  el.onclick = (e) => {
    const sb = e.target.closest("[data-seg] button");
    if (sb) { const p = { play: nb, sort, id: sel }; p[sb.parentElement.dataset.seg] = sb.dataset.v; setParams(p); render(el, new URLSearchParams(p)); return; }
    const tr = e.target.closest("tr[data-id]");
    if (tr) { const p = { play: nb, sort, id: tr.dataset.id }; setParams(p); render(el, new URLSearchParams(p)).then(() => { const d = document.getElementById("labDetail"); if (d) d.scrollIntoView({ behavior: "smooth" }); }); }
  };
}
