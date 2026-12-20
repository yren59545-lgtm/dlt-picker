// 04 走势分析：冷热、遗漏、形态走势、结构分布（和纯随机的理论分布比）、共现、历史组合、自相关和随机性检验
import { S, C, esc, table, pct, fx, pv, setParams, fOf, bOf } from "../app.js";
import { box, bars, lines, heat, legend } from "../charts.js";
import * as T from "../stats.js";

const WINS = [[10, "10 期"], [20, "20"], [30, "30"], [50, "50"], [100, "100"], [200, "200"], [500, "500"], [1000, "1000"], ["all", "全部"]];
const binSum = (v) => (v < 60 ? "<60" : v >= 120 ? "≥120" : `${Math.floor(v / 10) * 10}–${Math.floor(v / 10) * 10 + 9}`);
const SUM_ORDER = ["<60", "60–69", "70–79", "80–89", "90–99", "100–109", "110–119", "≥120"];
const binSpan = (v) => (v < 20 ? "<20" : v < 25 ? "20–24" : v < 30 ? "25–29" : "30–34");
function rebin(m, fn) { const o = new Map(); for (const [k, p] of m) { const b = fn(k); o.set(b, (o.get(b) || 0) + p); } return o; }
function dist(name, vals, th, order, fn) {
  const obs = new Map(); for (const v of vals) { const k = fn ? fn(v) : v; obs.set(k, (obs.get(k) || 0) + 1); }
  const thm = fn ? rebin(th, fn) : th, keys = order || [...thm.keys()].sort((a, b) => (typeof a === "number" ? a - b : (thm.get(b) || 0) - (thm.get(a) || 0)));
  return { name, obs, thm, keys, g: T.gof(obs, thm, keys), n: vals.length };
}
function distTable(d) {
  return table(["类别", { t: "出现期数", r: 1 }, { t: "占比", r: 1 }, { t: "纯随机理论占比", r: 1 }], d.keys.filter((k) => d.obs.get(k) || (d.thm.get(k) || 0) > 0.001).map((k) => [esc(k), d.obs.get(k) || 0, pct((d.obs.get(k) || 0) / d.n), pct(d.thm.get(k) || 0)]));
}

export async function render(el, params) {
  const D = S.D, N = S.N, wRaw = params.get("w") || "100", w = wRaw === "all" ? "all" : Math.max(5, Math.min(N, Number(wRaw) || 100));
  const [s, e] = T.windowOf(N, w), n = e - s, sel = Math.min(35, Math.max(1, Number(params.get("n")) || 1));
  const F = T.freq(D, s, e), omF = T.omissionStats(D, s, e, "f"), omB = T.omissionStats(D, s, e, "b"), hcl = C.hotClasses(D, e);
  const HCN = ["冷", "温", "热"];
  const rng = (i) => `${D[i][0]}`;
  const idx = Array.from({ length: n }, (_, k) => s + k), xl = idx.map(rng);
  const shapes = idx.map((i) => T.frontShape(fOf(D[i]), i ? fOf(D[i - 1]) : null)), bsh = idx.map((i) => T.backShape(bOf(D[i]), i ? bOf(D[i - 1]) : null));
  const smooth = n > 300 ? 20 : 1, sm = (arr) => (smooth === 1 ? arr : arr.map((_, i) => (i + 1 < smooth ? null : Math.round((arr.slice(i + 1 - smooth, i + 1).reduce((a, x) => a + x, 0) / smooth) * 100) / 100)));
  const TF = T.theoryFront(), TB = T.theoryBack();

  // ---- 结构分布
  const D1 = [
    dist("和值", shapes.map((x) => x.sum), TF.sum, SUM_ORDER, binSum),
    dist("跨度", shapes.map((x) => x.span), TF.span, ["<20", "20–24", "25–29", "30–34"], binSpan),
    dist("奇偶（奇数个数）", shapes.map((x) => x.odd), TF.odd),
    dist("大小（≥18 的个数）", shapes.map((x) => x.big), TF.big),
    dist("质合（质数个数）", shapes.map((x) => x.prime), TF.prime),
    dist("三区比（1–12:13–24:25–35）", shapes.map((x) => x.z3), TF.z3),
    dist("012 路（除以 3 余 0:1:2）", shapes.map((x) => x.r012), TF.r012),
    dist("连号（相邻号的对数）", shapes.map((x) => x.consec), TF.consec),
    dist("同尾号（组数）", shapes.map((x) => x.sameTail), TF.sameTail),
    dist("AC 值", shapes.map((x) => x.ac), TF.ac),
    dist("最小间距", shapes.map((x) => x.minGap), TF.minGap),
    dist("最大间距", shapes.map((x) => x.maxGap), TF.maxGap),
    dist("后区和值", bsh.map((x) => x.sum), TB.sum),
    dist("后区跨度", bsh.map((x) => x.span), TB.span),
    dist("后区奇偶（奇数个数）", bsh.map((x) => x.odd), TB.odd),
    dist("后区大小（≥7 的个数）", bsh.map((x) => x.big), TB.big),
    dist("后区连号", bsh.map((x) => x.consec), TB.consec),
  ];
  const rtF = T.repeatTest(D, s, e, "f"), rtB = T.repeatTest(D, s, e, "b");
  const adjObs = shapes.filter((x) => x.adjacent != null).map((x) => x.adjacent);
  const sumAcf = T.acf(shapes.map((x) => x.sum), Math.min(10, Math.max(1, n - 2))), runs = T.runsTest(shapes.map((x) => x.sum));
  const uF = T.freqUniform(F.f, n, "f"), uB = T.freqUniform(F.b, n, "b"), bp = T.backPairs(D, s, e);
  // 前后区独立性：前区和值三等分 × 后区和值三等分；前区奇数个数 × 后区奇数个数
  const cut = (m) => { const ks = [...m.keys()].sort((a, b) => a - b); let c = 0, t1 = null, t2 = null; for (const k of ks) { c += m.get(k); if (t1 == null && c >= 1 / 3) t1 = k; if (t2 == null && c >= 2 / 3) t2 = k; } return [t1, t2]; };
  const [f1, f2] = cut(TF.sum), [b1, b2] = cut(TB.sum), lvl = (v, a, b) => (v <= a ? "低" : v <= b ? "中" : "高");
  const indep1 = T.contingency(idx.map((i, k) => [lvl(shapes[k].sum, f1, f2), lvl(bsh[k].sum, b1, b2)]), ["低", "中", "高"], ["低", "中", "高"]);
  const oddG = (v) => (v <= 1 ? "0–1" : v >= 4 ? "4–5" : String(v));
  const indep2 = T.contingency(idx.map((i, k) => [oddG(shapes[k].odd), String(bsh[k].odd)]), ["0–1", "2", "3", "4–5"], ["0", "1", "2"]);
  const P = T.pairMatrix(D, s, e, "f"), PB = T.pairMatrix(D, s, e, "b"), ePair = (n * 20) / (35 * 34);
  const pairs = []; for (let a = 1; a <= 35; a++) for (let b = a + 1; b <= 35; b++) pairs.push([a, b, P[a][b]]);
  pairs.sort((x, y) => y[2] - x[2] || x[0] - y[0] || x[1] - y[1]);
  const tri = T.topTriples(D, s, e, 12), eTri = (n * 10) / 6545;
  const rep = T.repeatedCombos(D, N), expRep = (N * (N - 1)) / 2 / 324632, mo = n <= 1200 || w === "all" ? T.maxOverlapDist(D, s, e) : null;
  const tests = [
    ["前区 35 个号出现次数是否均匀", `χ²=${fx(uF.chi2, 1)}，自由度 ${uF.df}`, uF.p],
    ["后区 12 个号出现次数是否均匀", `χ²=${fx(uB.chi2, 1)}，自由度 ${uB.df}`, uB.p],
    ["后区 66 种两两组合是否均匀", `χ²=${fx(bp.chi2, 1)}，自由度 65`, bp.p],
    ["前区和值自相关（1–10 期滞后，Ljung-Box）", `Q=${fx(sumAcf.Q, 1)}`, sumAcf.p],
    ["前区和值游程检验（高低交替像不像随机）", runs ? `游程 ${runs.R}，随机应约 ${fx(runs.mu, 1)}` : "—", runs ? runs.p : null],
    ["上期前区号码下期又开出的个数", rtF.gof ? `平均 ${fx(rtF.mean, 3)}，随机应为 ${fx(rtF.mean0, 3)}` : "—", rtF.gof ? rtF.gof.p : null],
    ["上期后区号码下期又开出的个数", rtB.gof ? `平均 ${fx(rtB.mean, 3)}，随机应为 ${fx(rtB.mean0, 3)}` : "—", rtB.gof ? rtB.gof.p : null],
    ["前后区独立：前区和值 × 后区和值（各三等分）", `χ²=${fx(indep1.chi2, 2)}，自由度 ${indep1.df}`, indep1.p],
    ["前后区独立：前区奇数个数 × 后区奇数个数", `χ²=${fx(indep2.chi2, 2)}，自由度 ${indep2.df}`, indep2.p],
    ...D1.map((d) => [`${d.name}分布是否符合纯随机`, d.g ? `χ²=${fx(d.g.chi2, 1)}，自由度 ${d.g.df}` : "—", d.g ? d.g.p : null]),
  ];
  const holmP = C.holm(tests.map((t) => (t[2] == null ? 1 : t[2])));
  const nSig = holmP.filter((p) => p < 0.05).length;

  el.innerHTML = `
  <section class="card">
    <h2>统计窗口 <span class="right small muted">${n} 期：${D[s][0]}–${D[e - 1][0]}</span></h2>
    <div class="row">${WINS.map(([v, l]) => `<button type="button" data-w="${v}" class="${String(v) === String(w) ? "primary" : ""}">${l}</button>`).join("")}<input id="wCustom" inputmode="numeric" placeholder="自定义期数" style="width:110px"><button data-act="custom">看</button></div>
    <p class="tiny">下面都是描述过去的统计。公平开奖下每个前区号每期开出的概率都是 1/7、后区号都是 1/6，历史上出现多的号下期不会更容易开出。</p>
  </section>
  <section class="card">
    <h2>前区冷热和遗漏</h2>
    ${box(bars({ labels: Array.from({ length: 35 }, (_, i) => C.pad2(i + 1)), values: F.f.slice(1), ref: (n * 5) / 35, color: (i) => (hcl.f[i + 1] === 2 ? "var(--s2)" : hcl.f[i + 1] === 0 ? "var(--s1)" : "var(--s3)"), tip: (i, v) => `${C.pad2(i + 1)}：出现 ${v} 次（随机期望 ${fx((n * 5) / 35, 1)}）\n当前遗漏 ${omF[i + 1].cur} 期\n最近 30 期：${HCN[hcl.f[i + 1]]}号`, maxLabels: 35, aria: "前区号码出现次数" }),
      table(["号码", { t: "出现", r: 1 }, { t: "频率", r: 1 }, { t: "当前遗漏", r: 1 }, { t: "平均遗漏", r: 1 }, { t: "最大遗漏", r: 1 }, "最近30期"], omF.slice(1).map((o) => [C.pad2(o.n), o.count, pct(o.count / n), o.cur, o.avg == null ? "—" : fx(o.avg, 1), o.max, HCN[hcl.f[o.n]]])),
      { title: `出现次数（${n} 期）`, sub: "虚线 = 纯随机期望", legend: legend([["热号（最近 30 期前 12）", "var(--s2)"], ["温号", "var(--s3)"], ["冷号（后 12）", "var(--s1)"], ["随机期望", "", 1]]) })}
    ${box(bars({ labels: Array.from({ length: 35 }, (_, i) => C.pad2(i + 1)), values: omF.slice(1).map((o) => o.cur), ref: 6, tip: (i, v) => `${C.pad2(i + 1)}：已经 ${v} 期没开出\n窗口内平均遗漏 ${omF[i + 1].avg == null ? "—" : fx(omF[i + 1].avg, 1)}，最大 ${omF[i + 1].max}`, maxLabels: 35, aria: "前区当前遗漏" }),
      table(["号码", { t: "当前遗漏", r: 1 }], omF.slice(1).map((o) => [C.pad2(o.n), o.cur])), { title: "当前遗漏", sub: "虚线 = 随机下平均遗漏 6 期" })}
  </section>
  <section class="card">
    <h2>后区冷热和遗漏</h2>
    ${box(bars({ labels: Array.from({ length: 12 }, (_, i) => C.pad2(i + 1)), values: F.b.slice(1), ref: (n * 2) / 12, color: (i) => (hcl.b[i + 1] === 2 ? "var(--s2)" : hcl.b[i + 1] === 0 ? "var(--s1)" : "var(--s3)"), tip: (i, v) => `${C.pad2(i + 1)}：出现 ${v} 次（随机期望 ${fx((n * 2) / 12, 1)}）\n当前遗漏 ${omB[i + 1].cur} 期`, height: 150, aria: "后区号码出现次数" }),
      table(["号码", { t: "出现", r: 1 }, { t: "频率", r: 1 }, { t: "当前遗漏", r: 1 }, { t: "平均遗漏", r: 1 }, { t: "最大遗漏", r: 1 }, "最近30期"], omB.slice(1).map((o) => [C.pad2(o.n), o.count, pct(o.count / n), o.cur, o.avg == null ? "—" : fx(o.avg, 1), o.max, HCN[hcl.b[o.n]]])),
      { title: `出现次数（${n} 期）`, sub: "虚线 = 纯随机期望", legend: legend([["热号", "var(--s2)"], ["温号", "var(--s3)"], ["冷号", "var(--s1)"]]) })}
  </section>
  <section class="card">
    <h2>形态走势${smooth > 1 ? `<span class="right tiny">期数多，折线按每 ${smooth} 期平均</span>` : ""}</h2>
    ${box(lines({ x: xl, series: [{ name: "前区和值", values: sm(shapes.map((x) => x.sum)) }], refs: [{ v: 90 }], band: [90 - T.FRONT_SUM.sd, 90 + T.FRONT_SUM.sd], aria: "和值走势" }), table(["期号", "和值"], idx.map((i, k) => [D[i][0], shapes[k].sum]).reverse().slice(0, 200)), { title: "和值走势", sub: "虚线 = 随机均值 90，灰带 = ±1 个标准差" })}
    ${box(lines({ x: xl, series: [{ name: "跨度", values: sm(shapes.map((x) => x.span)), color: "var(--s4)" }], aria: "跨度走势" }), table(["期号", "跨度"], idx.map((i, k) => [D[i][0], shapes[k].span]).reverse().slice(0, 200)), { title: "跨度走势" })}
    ${box(lines({ x: xl, series: [{ name: "奇数个数", values: sm(shapes.map((x) => x.odd)) }, { name: "大号个数（≥18）", values: sm(shapes.map((x) => x.big)), color: "var(--s2)" }], refs: [{ v: 18 / 7 }], min: 0, max: 5, aria: "奇偶大小走势" }), table(["期号", "奇数个数", "大号个数"], idx.map((i, k) => [D[i][0], shapes[k].odd, shapes[k].big]).reverse().slice(0, 200)), { title: "奇偶、大小走势", sub: "虚线 = 随机均值 2.57", legend: legend([["奇数个数", "var(--s1)"], ["大号个数", "var(--s2)"]]) })}
    ${box(lines({ x: xl, series: [0, 1, 2].map((z) => ({ name: ["一区 1–12", "二区 13–24", "三区 25–35"][z], values: sm(shapes.map((x) => Number(x.z3.split(":")[z]))), color: ["var(--s1)", "var(--s2)", "var(--s3)"][z] })), min: 0, max: 5, aria: "三区走势" }), table(["期号", "三区比"], idx.map((i, k) => [D[i][0], shapes[k].z3]).reverse().slice(0, 200)), { title: "分区走势（三区各几个号）", legend: legend([["一区 1–12", "var(--s1)"], ["二区 13–24", "var(--s2)"], ["三区 25–35", "var(--s3)"]]) })}
    ${box(lines({ x: xl, series: [{ name: "后区和值", values: sm(bsh.map((x) => x.sum)), color: "var(--s2)" }], refs: [{ v: 13 }], aria: "后区和值走势" }), table(["期号", "后区", "后区和值"], idx.map((i, k) => [D[i][0], `${C.pad2(D[i][7])} ${C.pad2(D[i][8])}`, bsh[k].sum]).reverse().slice(0, 200)), { title: "后区走势（和值）", sub: "虚线 = 随机均值 13" })}
    <div class="row" style="margin-top:6px"><label class="small">单个号码的走势：前区 <select id="selN">${Array.from({ length: 35 }, (_, i) => `<option value="${i + 1}"${i + 1 === sel ? " selected" : ""}>${C.pad2(i + 1)}</option>`).join("")}</select></label></div>
    ${(() => { const os = T.omissionSeries(D, s, e, "f", sel), roll = idx.map((i) => { let c = 0; for (let j = Math.max(0, i - 29); j <= i; j++) if (D[j].slice(2, 7).includes(sel)) c++; return c; });
      return box(lines({ x: xl, series: [{ name: `${C.pad2(sel)} 遗漏`, values: os }], aria: "遗漏走势" }), table(["期号", "开奖前遗漏"], idx.map((i, k) => [D[i][0], os[k]]).reverse().slice(0, 200)), { title: `${C.pad2(sel)} 号遗漏走势`, sub: "每期开奖前已经几期没开出" })
        + box(lines({ x: xl, series: [{ name: `${C.pad2(sel)} 近 30 期出现次数`, values: roll, color: "var(--s2)" }], refs: [{ v: 30 / 7 }], min: 0, aria: "冷热走势" }), table(["期号", "近30期出现"], idx.map((i, k) => [D[i][0], roll[k]]).reverse().slice(0, 200)), { title: `${C.pad2(sel)} 号冷热走势`, sub: "截至每期（含）最近 30 期出现次数，虚线 = 随机期望 4.3" }); })()}
  </section>
  <section class="card">
    <h2>结构分布和纯随机比</h2>
    <p class="tiny">理论占比是把全部 324,632 种前区组合（后区 66 种）逐一数出来的：公平开奖时每种组合机会相同。p 值小说明这个窗口里的分布和纯随机差得多，但同时看很多项时会有几项碰巧偏小。</p>
    ${table(["项目", "最常见", "χ² 检验 p 值"], D1.map((d) => { const top = [...d.obs].sort((a, b) => b[1] - a[1])[0]; return [d.name, top ? `${esc(top[0])}（${pct(top[1] / d.n)}，理论 ${pct(d.thm.get(top[0]) || 0)}）` : "—", d.g ? pv(d.g.p) : "—"]; }))}
    ${D1.map((d) => `<details><summary>${d.name}</summary>${distTable(d)}</details>`).join("")}
    <details><summary>重号（和上一期相同的前区号）</summary>${table(["个数", { t: "出现", r: 1 }, { t: "占比", r: 1 }, { t: "理论占比", r: 1 }], rtF.dist.map((c, k) => [k, c, pct(c / rtF.n), pct(rtF.theory[k])]))}</details>
    <details><summary>邻号（上一期号码 ±1 的个数，只统计不比理论）</summary>${table(["个数", { t: "出现", r: 1 }, { t: "占比", r: 1 }], [0, 1, 2, 3, 4, 5].map((k) => [k, adjObs.filter((v) => v === k).length, pct(adjObs.filter((v) => v === k).length / Math.max(1, adjObs.length))]))}</details>
  </section>
  <section class="card">
    <h2>号码共现</h2>
    ${box(heat({ rows: Array.from({ length: 35 }, (_, i) => C.pad2(i + 1)), cols: Array.from({ length: 35 }, (_, i) => C.pad2(i + 1)), value: (i, j) => (i === j ? null : P[i + 1][j + 1]), tip: (i, j, v) => `${C.pad2(i + 1)} 和 ${C.pad2(j + 1)} 同期开出 ${v} 次\n随机期望 ${fx(ePair, 1)} 次`, every: 5, aria: "前区两两共现热力图" }),
      table(["号码对", { t: "同期开出", r: 1 }, { t: "随机期望", r: 1 }], pairs.slice(0, 30).map((p) => [`${C.pad2(p[0])} ${C.pad2(p[1])}`, p[2], fx(ePair, 1)])), { title: "前区两两共现", sub: `${n} 期，颜色越深同期开出越多` })}
    <div class="grid2" style="margin-top:8px"><div>${table(["最常同期开出的两个号", { t: "次数", r: 1 }, { t: "随机期望", r: 1 }], pairs.slice(0, 10).map((p) => [`${C.pad2(p[0])} ${C.pad2(p[1])}`, p[2], fx(ePair, 1)]))}</div>
    <div>${table(["最常同期开出的三个号", { t: "次数", r: 1 }, { t: "随机期望", r: 1 }], tri.map((t) => [t.t.map(C.pad2).join(" "), t.c, fx(eTri, 2)]))}</div></div>
    <p class="tiny">595 对号里总有几对碰巧特别多：最多的那对比期望高很多也很正常，不说明它们"爱一起出"。</p>
    ${box(heat({ rows: Array.from({ length: 12 }, (_, i) => C.pad2(i + 1)), cols: Array.from({ length: 12 }, (_, i) => C.pad2(i + 1)), value: (i, j) => (j <= i ? null : PB[i + 1][j + 1]), tip: (i, j, v) => `后区 ${C.pad2(i + 1)} ${C.pad2(j + 1)}：${v} 次\n随机期望 ${fx(n / 66, 1)} 次`, aria: "后区 66 种组合" }),
      table(["后区组合", { t: "次数", r: 1 }], [...bp.m].sort((a, b) => b[1] - a[1]).map(([k, c]) => [k.split(",").map((x) => C.pad2(+x)).join(" "), c])), { title: "后区全部 66 种组合", sub: `随机期望每种 ${fx(n / 66, 1)} 次；均匀性检验 p = ${pv(bp.p)}` })}
  </section>
  <section class="card">
    <h2>历史组合</h2>
    <p class="small">全部 ${N} 期里前区 5 个号完全相同的有 <b>${rep.length}</b> 组（纯随机下平均会有 ${fx(expRep, 1)} 组）：</p>
    ${rep.length ? table(["前区", "开出的期"], rep.map((v) => [fOf(D[v[0]]).map(C.pad2).join(" "), v.map((i) => `${D[i][0]}（后区 ${C.pad2(D[i][7])} ${C.pad2(D[i][8])}）`).join("、")])) : ""}
    ${mo ? `<p class="small" style="margin-top:8px">窗口内每期和它之前任何一期最多有几个前区号相同：</p>${table(["最多相同", ...[0, 1, 2, 3, 4, 5].map((k) => ({ t: `${k} 个`, r: 1 }))], [["期数", ...mo]])}` : ""}
  </section>
  <section class="card">
    <h2>自相关和随机性检验</h2>
    ${box(bars({ labels: sumAcf.r.map((_, i) => `滞后${i + 1}`), values: sumAcf.r.map((r) => Math.round(r * 1000) / 1000), band: [-sumAcf.band, sumAcf.band], color: (i, v) => (Math.abs(v) > sumAcf.band ? "var(--s2)" : "var(--s1)"), tip: (i, v) => `相隔 ${i + 1} 期的和值相关系数 ${v}\n随机时 95% 落在 ±${fx(sumAcf.band, 3)} 内`, height: 160, aria: "和值自相关" }),
      table(["滞后期数", { t: "自相关", r: 1 }], sumAcf.r.map((r, i) => [i + 1, fx(r, 3)])), { title: "前区和值的自相关", sub: "灰带 = 随机时 95% 范围" })}
    ${table(["检验", "统计量", { t: "p 值", r: 1 }, { t: "Holm 校正后", r: 1 }], tests.map((t, i) => [t[0], t[1], pv(t[2]), pv(holmP[i])]))}
    <p class="small" style="margin-top:6px">这个窗口一共 ${tests.length} 项检验，Holm 校正后 p &lt; 0.05 的有 <b>${nSig}</b> 项。${nSig ? "" : "也就是说，这些角度都看不出和纯随机开奖有区别。"}</p>
    <p class="tiny">号码频率检验按"同一期号码不放回"做了校正；前后区独立性检验里期望最少的格子是 ${fx(Math.min(indep1.minE, indep2.minE), 1)}（小于 5 时结果只作参考）。</p>
  </section>`;
  el.onclick = (ev) => {
    const b = ev.target.closest("[data-w]");
    if (b) { setParams({ w: b.dataset.w, n: sel }); render(el, new URLSearchParams({ w: b.dataset.w, n: sel })); return; }
    if (ev.target.closest("[data-act=custom]")) { const v = Number(document.getElementById("wCustom").value); if (v >= 5) { setParams({ w: v, n: sel }); render(el, new URLSearchParams({ w: v, n: sel })); } }
  };
  el.onchange = (ev) => { if (ev.target.id === "selN") { const p = { w: wRaw, n: ev.target.value }; setParams(p); render(el, new URLSearchParams(p)); } };
}
