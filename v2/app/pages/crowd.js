// 05 撞号分析：查一组号的撞号指数和特征贡献、风险分位数、大家都在买什么号、模型可信程度（样本外验证）
import { S, C, jsonOr, balls, esc, table, pct, fx, pv, toast, crowdEnv, nextInfo, pickerHTML, readPicker, togglePicker, pickText, fOf, bOf, setParams } from "../app.js";
import { box, bars, lines, legend } from "../charts.js";

export async function render(el, params) {
  const nx = nextInfo(), [ce, ev] = await Promise.all([crowdEnv(S.N), jsonOr("models/crowd_eval.json", null)]);
  const q = params.get("p") ? C.parsePick(params.get("p"), 2, 3) : null;
  if (!ce.model) { el.innerHTML = `<section class="card"><h2>撞号分析</h2><p class="small">缺 ${ce.year} 年的撞号模型（每年第一期冻结前用上一年的全部开奖重训）。</p></section>`; return; }
  const m = ce.model, sc = ce.scorer, nb = q ? q.b.length : 2;
  const names = C.CROWD_FEAT_NAMES || {};
  const res = q ? (() => {
    const s = sc.combo(q.f, q.b), pc = C.pctBelow(ce.dist[nb], s), idx = C.crowdIndexOf(sc, ce.dist[nb], q.f, q.b), BK = ["b_consec", "b_tail_same", "b_rep_last"];
    const x = C.crowdFeatures(q.f, q.b.slice(0, 2), sc.ctx), bd = q.b.map((n) => `${C.pad2(n)} ${m.back[n - 1] >= 0 ? "+" : ""}${fx(m.back[n - 1], 3)}`).join("，");
    const parts = [["前区号码", q.f.reduce((a, n) => a + m.front[n - 1], 0), q.f.map((n) => `${C.pad2(n)} ${m.front[n - 1] >= 0 ? "+" : ""}${fx(m.front[n - 1], 3)}`).join("，")],
      nb === 2 ? ["后区号码", q.b.reduce((a, n) => a + m.back[n - 1], 0), bd] : ["后区（3 注平均，含后区形状）", sc.backPart(q.b), bd]];
    for (const k of m.features) if (x[k] && (nb === 2 || !BK.includes(k))) parts.push([names[k] || k, (m.pattern[k] || 0) * x[k], `${x[k]} × ${fx(m.pattern[k], 3)}`]);
    // 历史上这组号（按 5+2 拆注）在每期能中什么
    const tiers = {}, bets = C.pairsOf(q.b); let best = [0, 0, null];
    for (const d of S.D) {
      const era = C.eraOf(S.eras, d[0]), f = fOf(d), b = bOf(d), fh = q.f.filter((n) => f.includes(n)).length;
      for (const bb of bets) { const bh = bb.filter((n) => b.includes(n)).length, k = C.tierIndex(era, fh, bh); if (k >= 0) { const key = era.tiers[k].name; tiers[key] = (tiers[key] || 0) + 1; } if (fh * 10 + bh > best[0] * 10 + best[1]) best = [fh, bh, d[0]]; }
    }
    const odd = x.n_consec >= 3 || x.ap4 || x.span_le10 || x.all_le12 || x.same_end3 || x.sym_pairs >= 2 || x.rep_last >= 3;
    return { s, pc, idx, lv: C.crowdLevel(pc), parts, tiers, best, odd };
  })() : null;

  // 风险分位数：4000 个随机组合的撞号指数分布
  const dist = ce.dist[nb], med = C.median(dist), idxs = Array.from(dist, (v) => Math.exp(v - med)), qs = [0.1, 0.25, 0.5, 0.75, 0.9].map((p) => idxs[Math.floor(p * (idxs.length - 1))]);
  const bins = []; for (let b = 0.4; b < 2.2; b += 0.1) bins.push(b);
  const hist = bins.map((b) => idxs.filter((v) => v >= b && v < b + 0.1).length);
  const frontMul = m.front.map((c) => Math.exp(c)), backMul = m.back.map((c) => Math.exp(c));
  const models = ev ? Object.entries(ev.models) : [];
  const champ = ev ? ev.models[ev.champion.family] : null, v1 = ev ? ev.models.v1 : null;

  el.innerHTML = `
  <section class="card">
    <h2>查一组号</h2>
    <div class="row"><input id="cIn" placeholder="如 03 11 17 26 33 + 04 09" value="${q ? esc(pickText(q)) : ""}" style="flex:1;min-width:220px"><button data-act="check" class="primary">查</button><button data-act="fromGrid">用下面格子里选的</button></div>
    <details style="margin-top:6px"><summary>点号码选</summary>${pickerHTML("cp", q || { f: [], b: [] }, 3)}</details>
    ${res ? `<hr><div class="big">${balls(q.f, q.b)}</div>
      <p>撞号指数 <b>${fx(res.idx, 2)}</b>：${res.lv[0]}。比 ${pct(res.pc, 0)} 的随机组合高（1.00 = 随机组合的中位数）。</p>
      ${res.odd ? `<div class="alert" style="margin:6px 0">这组号很"规则"（连号多、等差、挤在一小段、同尾，或照抄上期三个以上等）。这类组合历史上几乎没开出过，模型是用开出过的号反推的，对它们只能外推，打分可能明显低估实际买的人数。</div>` : ""}
      ${table(["哪部分", { t: "对打分的贡献", r: 1 }, "明细"], [["基准（截距 + 年份水平）", fx(m.intercept + m.level_last_year, 3), esc(m.version)], ...res.parts.map((p) => [esc(p[0]), fx(p[1], 3), esc(p[2])])])}
      <p class="tiny">打分是对数尺度：贡献 +0.1 大约等于"二等奖中奖注数多 10%"。5+3 的后区按三注的平均算。</p>
      <h3>这组号放回全部 ${S.D.length} 期历史，会中什么（按 5+2 拆注，号码全一样也只是事后对照）</h3>
      ${Object.keys(res.tiers).length ? table(["奖级", { t: "注次", r: 1 }], Object.entries(res.tiers).map(([k, v]) => [k, v])) : `<p class="small muted">一次都没中过。</p>`}
      <p class="small">最好的一次：前区中 ${res.best[0]} 个 + 后区中 ${res.best[1]} 个${res.best[2] ? `（${res.best[2]} 期）` : ""}。</p>` : `<p class="tiny">默认按 ${nx.issue} 期（${ce.year} 年模型）的情况打分：上期号码、最近 30 期热号都会影响打分。</p>`}
  </section>
  <section class="card">
    <h2>风险分位数</h2>
    ${box(bars({ labels: bins.map((b) => fx(b, 1)), values: hist, color: (i) => (res && res.idx >= bins[i] && res.idx < bins[i] + 0.1 ? "var(--s2)" : "var(--s1)"), tip: (i, v) => `撞号指数 ${fx(bins[i], 1)}–${fx(bins[i] + 0.1, 1)}：${v} 个随机组合`, height: 150, aria: "随机组合撞号指数分布" }),
      table(["分位", { t: "撞号指数", r: 1 }], [["10%", fx(qs[0], 2)], ["25%（少撞号门槛）", fx(qs[1], 2)], ["50%", fx(qs[2], 2)], ["75%", fx(qs[3], 2)], ["90%", fx(qs[4], 2)]]), { title: `4000 个随机 ${nb === 3 ? "5+3" : "5+2"} 组合的撞号指数`, sub: res ? "橙色 = 你查的这组所在的位置" : "", note: `分位：10% ${fx(qs[0], 2)} · 25% ${fx(qs[1], 2)} · 50% 1.00 · 75% ${fx(qs[3], 2)} · 90% ${fx(qs[4], 2)}。"少撞号"策略只挑最低的 25%。` })}
  </section>
  <section class="card">
    <h2>大家都在买什么号</h2>
    <p class="tiny">从历年二等奖中奖注数反推的"相对热门程度"（间接估计，不是购买人数）。1.0 = 平均；1.2 = 这个号开出时，同一档奖的中奖注数大约多 20%。</p>
    ${box(bars({ labels: Array.from({ length: 35 }, (_, i) => C.pad2(i + 1)), values: frontMul.map((v) => Math.round(v * 1000) / 1000), ref: 1, color: (i, v) => (v >= 1 ? "var(--s2)" : "var(--s1)"), tip: (i, v) => `${C.pad2(i + 1)}：相对热门 ${fx(v, 2)}`, maxLabels: 35, aria: "前区号码热门程度" }),
      table(["号码", { t: "相对热门", r: 1 }], frontMul.map((v, i) => [C.pad2(i + 1), fx(v, 3)])), { title: "前区号码", legend: legend([["比平均热门", "var(--s2)"], ["比平均冷门", "var(--s1)"]]) })}
    ${box(bars({ labels: Array.from({ length: 12 }, (_, i) => C.pad2(i + 1)), values: backMul.map((v) => Math.round(v * 1000) / 1000), ref: 1, color: (i, v) => (v >= 1 ? "var(--s2)" : "var(--s1)"), tip: (i, v) => `${C.pad2(i + 1)}：相对热门 ${fx(v, 2)}`, height: 140, aria: "后区号码热门程度" }),
      table(["号码", { t: "相对热门", r: 1 }], backMul.map((v, i) => [C.pad2(i + 1), fx(v, 3)])), { title: "后区号码" })}
    ${table(["选号习惯", { t: "系数", r: 1 }, { t: "倍数", r: 1 }], m.features.map((k) => [esc(names[k] || k), fx(m.pattern[k], 3), fx(Math.exp(m.pattern[k] || 0), 2)]))}
    <p class="tiny">倍数大于 1 表示有这种习惯的组合更多人买（比如连号、和上期一样的号）。模型 ${esc(m.version)}，只用 ${esc(m.trained_through.issue)} 期及以前的 ${m.n_train} 期训练。</p>
  </section>
  ${ev ? `<section class="card">
    <h2>模型可信程度（样本外验证）</h2>
    <p class="small">做法：给第 Y 年用的模型只用 Y 年以前的开奖训练，再拿 Y 年真实的二等奖注数检验，2010–2026 年逐年这样做（共 ${champ.n} 期）。目标是"这期二等奖实际注数 ÷ 纯随机选号时的期望注数"，是间接估计，不是真实投注明细。</p>
    ${table(["模型", { t: "样本外 R²", r: 1 }, { t: "MAE", r: 1 }, { t: "RMSE", r: 1 }, { t: "年内 Spearman", r: 1 }, { t: "校准斜率", r: 1 }, "最冷门 1/4 注数比（95% 区间）"], models.map(([k, v]) => {
      const cal = v.calibration && v.calibration.slope_pooled, lf = v.lift && v.lift.low_vs_all;
      return [`${esc(v.label)}${k === ev.champion.family ? " ★正式" : ""}`, fx(v.pooled.r2, 3), fx(v.pooled.mae, 3), fx(v.pooled.rmse, 3), v.pooled.spearman_within_mean == null ? "—" : `${fx(v.pooled.spearman_within_mean, 3)}（${v.pooled.spearman_within_years_positive}/${v.pooled.spearman_within_years} 年为正）`, cal == null ? "—" : fx(cal, 2), lf ? `${fx(lf.est, 3)}（${fx(lf.ci[0], 3)}–${fx(lf.ci[1], 3)}）` : "—"];
    }))}
    <p class="small" style="margin-top:6px">正式模型：${esc(ev.champion.status)}。选法事先定好：${esc(ev.models[ev.champion.family].label)} 是对数线性模型里"年内 Spearman 平均"最高、且校准斜率 > 0、最冷门四分之一的注数比整体低于 1 的那个。树模型（CatBoost 等）样本外指标相近，但网页里没法逐条复算，只做离线对比。</p>
    <h3>升级前后对比</h3>
    ${table(["", { t: "R²", r: 1 }, "说明"], [["旧版撞号模型（全部数据训练后自己评自己）", fx(ev.v1_insample.original_csv.r2, 4), "样本内：训练和评估用同一批数据，偏乐观"], ["旧版同样做法，改成逐年样本外", fx(v1.pooled.r2, 4), `年内 Spearman ${fx(v1.pooled.spearman_within_mean, 3)}`], [`新版正式模型（${esc(champ.label)}）`, fx(champ.pooled.r2, 4), `年内 Spearman ${fx(champ.pooled.spearman_within_mean, 3)}；最冷门 1/4 注数比 ${fx(champ.lift.low_vs_all.est, 3)}`]])}
    ${box(lines({ x: champ.per_year.map((r) => String(r.year)), series: [{ name: "新版正式模型", values: champ.per_year.map((r) => r.spearman) }, { name: "旧版做法", values: v1.per_year.map((r) => r.spearman), color: "var(--s2)" }], refs: [{ v: 0 }], aria: "逐年 Spearman" }),
      table(["年份", { t: "新版", r: 1 }, { t: "旧版做法", r: 1 }, { t: "期数", r: 1 }], champ.per_year.map((r, i) => [r.year, fx(r.spearman, 3), fx(v1.per_year[i] && v1.per_year[i].spearman, 3), r.n])), { title: "逐年样本外 Spearman", sub: "越高说明排序越准；0 = 没用", legend: legend([["新版正式模型", "var(--s1)"], ["旧版做法", "var(--s2)"]]) })}
    ${box(bars({ labels: champ.calibration.bins_pooled.map((b) => `第${b.bin}组`), values: champ.calibration.bins_pooled.map((b) => Math.round(b.mean_ratio * 1000) / 1000), ref: 1, tip: (i, v) => `模型打分第 ${i + 1} 组（从冷到热）\n二等奖实际注数 / 随机期望 = ${v}`, height: 150, aria: "校准" }),
      table(["组（从冷到热）", { t: "期数", r: 1 }, { t: "实际/期望", r: 1 }], champ.calibration.bins_pooled.map((b) => [b.bin, b.n, fx(b.mean_ratio, 3)])), { title: "校准：按模型打分分 10 组，看真实注数", sub: "越往右应越高" })}
    <p class="small">一等奖也一样：模型认为最冷门的四分之一里，每期一等奖注数是全体平均的 ${fx(champ.tier1.count_per_draw.low_vs_all.est, 3)} 倍（95% 区间 ${fx(champ.tier1.count_per_draw.low_vs_all.ci[0], 3)}–${fx(champ.tier1.count_per_draw.low_vs_all.ci[1], 3)}）。单期误差很大：80% 的期实际注数落在预测的 ${fx(champ.interval.pi80_ratio_mult_2020_2026[0], 2)}–${fx(champ.interval.pi80_ratio_mult_2020_2026[1], 2)} 倍之间。</p>
    <p class="small">稳定性：相邻两年重训的前区系数相关 ${fx(champ.stability_front.mean, 3)}（最低 ${fx(champ.stability_front.min, 3)}）。</p>
    <p class="tiny">撞号指数只影响"万一中了要和多少人分"，不影响中不中奖；也不能说成真实的购买人数。少撞号策略在历史上的中奖情况见<a href="#/lab">策略排行</a>的 M10。</p>
  </section>` : ""}`;

  el.onclick = (e) => {
    const pn = e.target.closest("[data-pn]");
    if (pn) { togglePicker(pn); return; }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    let p = null;
    if (a.dataset.act === "check") p = C.parsePick(document.getElementById("cIn").value, 2, 3);
    if (a.dataset.act === "fromGrid") { const g = readPicker(el, "cp"); p = g.f.length === 5 && (g.b.length === 2 || g.b.length === 3) ? g : null; }
    if (!p) { toast("号码不对：前区 5 个（1–35），后区 2 或 3 个（1–12）"); return; }
    setParams({ p: pickText(p) }); render(el, new URLSearchParams({ p: pickText(p) }));
  };
}
