// 02 本期选号：上期开奖 / 系统上期的号 / 我上期买的号 三方对比 → 按上期推算下一期（默认冷热对照、5+3 复式）
import { S, C, json, jsonOr, balls, tag, esc, seg, table, copy, toast, store, nextInfo, fOf, bOf, crowdEnv, pickText, pct, fx, setParams, tm, ask } from "../app.js";
import { frontShape, backShape, repeatTest } from "../stats.js";
import { loadRecords, saveRecords, newRecord, betsOf } from "../records.js";

const RULES = ["hot", "keep", "avoid", "follow", "stay", "rand", "low", "multi"];
async function sysPick(issue, labId, nb, official) {
  // 系统在某一期给这个策略的号：先找开奖前冻结记录，再找历史模拟
  const idx = await jsonOr("frozen/index.json", { frozen: [] }), fr = idx.frozen.some((x) => x.issue === issue) ? await jsonOr(`frozen/${issue}.json`, null) : null;
  if (fr) { const p = fr.picks.find((x) => x.id === labId && x.play === (nb === 3 ? "5+3" : "5+2")); if (p) return { f: p.f, b: p.b, kind: "frozen", at: fr.generated_at }; }
  if (!official) return null;
  const issues = await jsonOr("backtest/issues.json", []), i = issues.indexOf(issue);
  if (i < 0) return null;
  const arr = await jsonOr(`backtest/picks/${labId}_${nb}.json`, []), s = arr[i];
  if (!s) return null;
  const n = s.split("|")[0].match(/\d\d/g).map(Number);
  return { f: n.slice(0, 5), b: n.slice(5), kind: "sim" };
}
function hcText(arr, cls) { const c = C.hcCount(arr, cls); return `${c[2]} 热 ${c[1]} 温 ${c[0]} 冷`; }

export async function render(el, params) {
  const D = S.D, N = S.N, W = D[N - 1], Wp = { f: fOf(W), b: bOf(W) }, nx = nextInfo();
  const nb = params.get("play") === "2" ? 2 : 3, rule = RULES.includes(params.get("rule")) ? params.get("rule") : "hot";
  const official = S.official.some((d) => d[0] === W[0]);
  const recs = loadRecords(), myLast = recs.filter((r) => r.issue === W[0] && r.bought);
  const usable = myLast.filter((r) => r.f.length === 5 && (r.b.length === 2 || r.b.length === 3));
  const mine = usable[0] ? { f: usable[0].f, b: usable[0].b } : null;
  const base = params.get("base") === "sys" || !mine ? "sys" : "mine";
  const lab = C.DERIVE[rule].lab;
  const [B, ce, reg, frNext] = await Promise.all([sysPick(W[0], lab, nb, official), crowdEnv(N), jsonOr("models/registry.json", null), jsonOr("frozen/index.json", { frozen: [] }).then((ix) => (ix.frozen.some((x) => x.issue === nx.issue) ? jsonOr(`frozen/${nx.issue}.json`, null) : null))]);
  const w14 = reg && reg.m14 && reg.m14.current;
  const env = { hc: { pre: C.hotClasses(D, N - 1), cur: C.hotClasses(D, N) }, scorer: ce.scorer, dist: ce.dist, m14: w14 ? { f: C.m14Scores(w14.w_front, D, N, "f"), b: C.m14Scores(w14.w_back, D, N, "b") } : null };
  const M = base === "mine" ? mine : B;
  let next = null, why = "";
  if (!M) why = "没有上期的号可以推：先在下面录入你上期买的号，或者改用系统上期的号。";
  else if (rule === "multi" && !env.m14) why = "多特征模型的参数没读到。";
  else next = C.derivePick(rule, Wp, M, nb, env);
  const savedAll = store.get("saved", {}), skey = `${nx.issue}|${nb}`, saved = savedAll[skey];
  const shown = saved || next;
  const crowd = (p) => { if (!ce.scorer || !p) return ""; const s = ce.scorer.combo(p.f, p.b), pc = C.pctBelow(ce.dist[nb], s), lv = C.crowdLevel(pc); return `撞号指数 <b>${fx(C.crowdIndexOf(ce.scorer, ce.dist[nb], p.f, p.b), 2)}</b>（${lv[0]}，比 ${pct(pc, 0)} 的随机组合高）`; };
  const frozenSame = (p) => { if (!frNext || !p) return null; const q = frNext.picks.find((x) => x.id === lab && x.play === (nb === 3 ? "5+3" : "5+2")); return q ? q.f.join() === p.f.join() && q.b.join() === p.b.join() : null; };

  // ---- 三方对比表
  const pre = env.hc.pre, prevD = N >= 2 ? D[N - 2] : null, prevF = prevD ? fOf(prevD) : null, prevB = prevD ? bOf(prevD) : null, om = C.omissions(D, N - 1, "f"), omb = C.omissions(D, N - 1, "b");
  const cols = [["A 上期开奖", Wp], ["B 系统上期的号", B], ["C 我上期买的号", mine]];
  const val = (p, fn) => (p ? fn(p) : "—");
  const dv = (a, b) => (typeof a === "number" && typeof b === "number" && a !== b ? ` <span class="${b > a ? "diff-up" : "diff-dn"}">${b > a ? "+" : ""}${b - a}</span>` : "");
  const metric = (name, fn, numeric) => [name, ...cols.map(([, p], i) => { if (!p) return "—"; const v = fn(p); return numeric && i > 0 ? `${v}${dv(fn(Wp), v)}` : v; })];
  const sh = (p) => frontShape(p.f, prevF), bs = (p) => backShape(p.b, prevB);
  const hits = (p) => ({ f: p.f.filter((x) => Wp.f.includes(x)), b: p.b.filter((x) => Wp.b.includes(x)) });
  const rows = [
    ["号码", ...cols.map(([, p], i) => (p ? balls(p.f, p.b, i ? { small: true, hitF: hits(p).f, hitB: hits(p).b, mark: true } : { small: true }) : "—"))],
    ["前区命中", "—", ...cols.slice(1).map(([, p]) => val(p, (q) => `${hits(q).f.length} 个${hits(q).f.length ? "：" + hits(q).f.map(C.pad2).join(" ") : ""}`))],
    ["后区命中", "—", ...cols.slice(1).map(([, p]) => val(p, (q) => `${hits(q).b.length} 个${hits(q).b.length ? "：" + hits(q).b.map(C.pad2).join(" ") : ""}`))],
    ["没中的号", "—", ...cols.slice(1).map(([, p]) => val(p, (q) => q.f.filter((x) => !Wp.f.includes(x)).map(C.pad2).join(" ") + " + " + q.b.filter((x) => !Wp.b.includes(x)).map(C.pad2).join(" ")))],
    metric("前区冷温热", (p) => hcText(p.f, pre.f)),
    metric("热号个数", (p) => C.hcCount(p.f, pre.f)[2], true),
    metric("温号个数", (p) => C.hcCount(p.f, pre.f)[1], true),
    metric("冷号个数", (p) => C.hcCount(p.f, pre.f)[0], true),
    metric("后区冷温热", (p) => hcText(p.b, pre.b)),
    metric("奇偶（奇:偶）", (p) => `${sh(p).odd}:${5 - sh(p).odd}`),
    metric("大小（≥18 为大）", (p) => `${sh(p).big}:${5 - sh(p).big}`),
    metric("和值", (p) => sh(p).sum, true),
    metric("跨度", (p) => sh(p).span, true),
    metric("三区（1–12:13–24:25–35）", (p) => sh(p).z3),
    metric("连号（相邻的对数）", (p) => sh(p).consec, true),
    metric(`重号（和 ${prevD ? prevD[0] : "上上"} 期相同）`, (p) => (prevF ? sh(p).repeat : "—"), true),
    metric("邻号（上上期号码 ±1）", (p) => (prevF ? sh(p).adjacent : "—"), true),
    metric("同尾号（组）", (p) => sh(p).sameTail, true),
    metric("前区遗漏合计", (p) => p.f.reduce((s, x) => s + om[x], 0), true),
    metric("后区遗漏合计", (p) => p.b.reduce((s, x) => s + omb[x], 0), true),
    metric("后区奇偶 / 大小（≥7）", (p) => `${bs(p).odd}:${p.b.length - bs(p).odd} / ${bs(p).big}:${p.b.length - bs(p).big}`),
    metric("后区和值", (p) => bs(p).sum, true),
    metric("前后区组合", (p) => `${sh(p).odd}奇${sh(p).big}大 · 后${bs(p).odd}奇${bs(p).big}大`),
  ];
  const rtF = repeatTest(D, 0, N, "f"), rtB = repeatTest(D, 0, N, "b"), rt500 = repeatTest(D, Math.max(0, N - 500), N, "f");
  const sysNext = frNext ? frNext.picks.filter((p) => p.play === (nb === 3 ? "5+3" : "5+2")) : [];

  el.innerHTML = `
  ${S.manualUsed.length ? `<div class="alert" style="margin-bottom:10px">${tag("manual")} 上期开奖 ${W[0]} 是你手动补充的，官方数据更新后会自动换成官方的。</div>` : ""}
  <section class="card">
    <h2>按上期推算下一期 <span class="right">${seg("play", [[3, "5+3 复式"], [2, "5+2 单式"]], nb)}</span></h2>
    <div class="row" style="margin-bottom:6px">${seg("rule", RULES.map((r) => [r, C.DERIVE[r].name]), rule)}</div>
    <p class="tiny">${esc(C.DERIVE[rule].desc)} 对应实验室策略 ${lab}，它的历史成绩在<a href="#/lab?play=${nb}">策略排行</a>。</p>
  </section>
  <section class="card">
    <h2>上期对比 <span class="right small muted">${W[0]} 期 · ${W[1]}</span></h2>
    <div class="pickrow"><span class="lbl">A 上期开奖</span>${balls(Wp.f, Wp.b)}</div>
    <div class="pickrow"><span class="lbl">B 系统上期的号</span>${B ? `${balls(B.f, B.b, { hitF: hits(B).f, hitB: hits(B).b, mark: true })} ${tag(B.kind)}` : `<span class="small muted">没有（${official ? "这一期没有这个策略的记录" : "手动补充的期没有系统记录"}）</span>`}</div>
    <div class="pickrow"><span class="lbl">C 我上期买的号</span>${mine ? `${balls(mine.f, mine.b, { hitF: hits(mine).f, hitB: hits(mine).b, mark: true })} ${tag("mine")}` : `<span class="small muted">没有记录</span>`}</div>
    ${myLast.length > usable.length ? `<p class="tiny">你上期还有 ${myLast.length - usable.length} 组大复式，推算只用 5+2 / 5+3 的那组；完整核对在<a href="#/mine">我的记录</a>。</p>` : ""}
    <div class="row" style="margin-top:8px"><input id="mineIn" placeholder="录入我上期实际买的号，如 01 05 12 23 30 + 02 08 11" style="flex:1;min-width:240px" value="${mine ? esc(pickText(mine)) : ""}"><button data-act="saveMine" class="primary">${mine ? "改成我实际买的号" : "录入并推算"}</button>${mine ? `<button data-act="clearMine">清空</button>` : ""}</div>
    <p class="tiny">冷温热按 ${W[0]} 期开奖之前最近 30 期算（前区 12 热 11 温 12 冷，后区各 4 个）；小字是和上期开奖相比多了还是少了。</p>
    ${table(["项目", "A 上期开奖", "B 系统上期的号", "C 我上期买的号"], rows, { cls: "cmp" })}
  </section>
  <section class="card">
    <h2>下一期 ${nx.issue} 期的号 ${saved ? tag("mine") : tag("next")}<span class="right">${mine ? seg("base", [["mine", "用我上期的号推"], ["sys", "用系统上期的号推"]], base) : ""}</span></h2>
    ${shown ? `<div class="big">${balls(shown.f, shown.b)}</div>
      <p class="small">${crowd(shown)}</p>
      ${saved ? `<p class="small">这组号是你 ${tm(saved.at)} 保存的（${esc(C.DERIVE[saved.rule] ? C.DERIVE[saved.rule].name : saved.rule)}），不会自己改变。${next && (next.f.join() !== saved.f.join() || next.b.join() !== saved.b.join()) ? `按现在的设置推算是 ${pickText(next)}。` : ""}</p>`
        : `<p class="small">${base === "mine" ? "用你上期买的号" : "用系统上期的号"}按"${C.DERIVE[rule].name}"推算；同样的上期开奖、同样的上期号码，推出来永远是这一组。${frozenSame(shown) === true ? ` 和系统开奖前冻结的 ${lab} 号码一样。` : frozenSame(shown) === false ? ` 和系统冻结的 ${lab} 号码不同，因为上期的号不一样。` : ""}</p>`}
      <div class="row"><button data-act="copy" data-t="${esc(pickText(shown))}">复制号码</button>${saved ? `${next ? `<button data-act="useNew">改用现在的推算</button>` : ""}<button data-act="unsave">删除保存</button>` : `<button data-act="save" class="primary">保存这组</button>`}<button data-act="bought">我买了这组</button><button data-act="reset">恢复默认</button></div>
      <p class="tiny">${nb === 3 ? "5+3 复式 = 3 注，6 元" : "5+2 单式 = 1 注，2 元"}。"保存"只记在这台设备上；"我买了这组"会记进<a href="#/mine">我的记录</a>，开奖后自动核对。</p>`
    : `<p class="small muted">${esc(why)}</p>`}
  </section>
  <section class="card">
    <h2>系统冻结的下一期号码 ${frNext ? tag("frozen") : ""}<span class="right small">${frNext ? `<button data-act="copyAll">复制全部号码</button>` : ""}</span></h2>
    ${frNext ? `<p class="tiny">${tm(frNext.generated_at)} 冻结，用到 ${frNext.input.last_issue} 期为止的数据；撞号模型 ${esc(frNext.models.crowd.version)}。开奖后自动结算。</p>
      <div class="list">${sysNext.map((p) => `<div class="pickrow"><span class="lbl">${p.id} ${esc(p.name)}</span>${balls(p.f, p.b, { small: true })}<span class="tiny">撞号 ${fx(p.crowd_index, 2)}</span></div>`).join("")}</div>`
    : `<p class="small muted">${nx.issue} 期还没冻结。自动任务查到 ${W[0]} 期开奖后，会在 ${nx.date} 20:00 停售前冻结。${S.manualUsed.length ? "上期是手动补充的，系统还没有这一期的数据。" : ""}</p>`}
  </section>
  <section class="card">
    <h2>随手出号 ${tag("next")}</h2>
    <div class="row">${seg("freeMode", [["rand", "纯随机"], ["low", "少撞号"]], store.get("free_mode", "low"))}<button data-act="free1">换一组</button><button data-act="free5">再出一批（5 组）</button></div>
    <div id="freeOut" class="list" style="margin-top:6px"></div>
    <p class="tiny">种子 = 期号 + 这台设备的随机串 + 第几次点，所以每台设备出的号不同（不容易和别人撞号）；中奖机会和任何一组号都一样。</p>
  </section>
  <section class="card">
    <h2>上期开奖号能不能预测下一期？</h2>
    <p class="small">如果上期号码对下期有影响，"上期号码下期又开出几个"的分布就会偏离纯随机。检验结果（全部 ${rtF.n} 次相邻两期）：</p>
    ${table(["", "平均重复几个", "纯随机应为", "分布检验 p 值", "结论"], [
      ["前区（全部历史）", fx(rtF.mean, 3), fx(rtF.mean0, 3), rtF.gof ? fx(rtF.gof.p, 3) : "—", rtF.gof && rtF.gof.p < 0.05 ? "有差异" : "看不出关联"],
      [`前区（最近 ${rt500.n} 次）`, fx(rt500.mean, 3), fx(rt500.mean0, 3), rt500.gof ? fx(rt500.gof.p, 3) : "—", rt500.gof && rt500.gof.p < 0.05 ? "有差异" : "看不出关联"],
      ["后区（全部历史）", fx(rtB.mean, 3), fx(rtB.mean0, 3), rtB.gof ? fx(rtB.gof.p, 3) : "—", rtB.gof && rtB.gof.p < 0.05 ? "有差异" : "看不出关联"],
    ])}
    <p class="tiny">p 值小于 0.05 才算"有差异"，而且同时看好几项时要更严格。上期推算的各种方法和纯随机的历史对比在<a href="#/lab?play=${nb}">策略排行</a>。</p>
  </section>`;

  // ---- 随手出号
  const salt = store.get("salt") || (() => { const s = Math.random().toString(36).slice(2, 10); store.set("salt", s); return s; })();
  const freeGen = (k) => {
    const mode = store.get("free_mode", "low"), nonces = store.get("nonce", {}), base0 = nonces[nx.issue] || 0, out = [];
    for (let j = 0; j < k; j++) {
      const s = C.seeded(`free|${nx.issue}|${nb}|${mode}|${salt}|${base0 + j}`), p = mode === "low" ? C.lowCrowdPick(ce.scorer, ce.dist && ce.dist[nb], nb, s.rnd) : C.randomCombo(nb, s.rnd);
      out.push(p);
    }
    nonces[nx.issue] = base0 + k; store.set("nonce", nonces);
    document.getElementById("freeOut").innerHTML = out.map((p) => `<div class="pickrow">${balls(p.f, p.b, { small: true })}<span class="tiny">${ce.scorer ? "撞号 " + fx(C.crowdIndexOf(ce.scorer, ce.dist[nb], p.f, p.b), 2) : ""}</span><button class="cbtn" data-act="copy" data-t="${esc(pickText(p))}">复制</button></div>`).join("");
  };

  el.onclick = async (e) => {
    const sb = e.target.closest("[data-seg] button");
    if (sb) {
      const name = sb.parentElement.dataset.seg, v = sb.dataset.v;
      if (name === "freeMode") { store.set("free_mode", v); sb.parentElement.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === sb)); return; }
      const p = { play: nb, rule, base }; p[name] = v; setParams(p); render(el, new URLSearchParams(p)); return;
    }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    const act = a.dataset.act, rs = loadRecords();
    if (act === "copy") copy(a.dataset.t);
    else if (act === "copyAll") copy(sysNext.map((p) => `${p.id} ${p.name}：${pickText(p)}`).join("\n"));
    else if (act === "saveMine") {
      const p = C.parsePick(document.getElementById("mineIn").value, 2, 3);
      if (!p) { toast("号码不对：前区 5 个（1–35），后区 2 或 3 个（1–12）"); return; }
      const old = rs.find((r) => r.issue === W[0] && r.bought && r.f.length === 5 && r.b.length <= 3);
      if (old) { old.f = p.f; old.b = p.b; old.cost = betsOf(old) * (2 + (old.addon ? 1 : 0)) * (old.multi || 1); old.src = "本期选号·改成实际买的号"; }
      else rs.push(newRecord({ issue: W[0], f: p.f, b: p.b, bought: true, src: "本期选号·录入上期", date: W[1] }));
      saveRecords(rs); toast("已记进我的记录"); render(el, new URLSearchParams({ play: nb, rule, base: "mine" }));
    } else if (act === "clearMine") {
      if (!(await ask("删掉你上期这条购买记录？（可以在我的记录里重新录入）", "删除"))) return;
      const i = rs.findIndex((r) => r.issue === W[0] && r.bought && r.f.length === 5 && r.b.length <= 3);
      if (i >= 0) rs.splice(i, 1); saveRecords(rs); render(el, new URLSearchParams({ play: nb, rule, base: "sys" }));
    } else if (act === "save" || act === "useNew") {
      savedAll[skey] = { f: next.f, b: next.b, rule, base, at: new Date(Date.now() + C.BJ).toISOString().slice(0, 19) + "+08:00" };
      store.set("saved", savedAll); toast("已保存，不会自己改变"); render(el, params);
    } else if (act === "unsave") { delete savedAll[skey]; store.set("saved", savedAll); render(el, params); }
    else if (act === "bought") {
      if (rs.some((r) => r.issue === nx.issue && r.f.join() === shown.f.join() && r.b.join() === shown.b.join())) { toast("这组已经在我的记录里了"); return; }
      rs.push(newRecord({ issue: nx.issue, f: shown.f, b: shown.b, bought: true, src: `本期选号·${C.DERIVE[saved ? saved.rule : rule] ? C.DERIVE[saved ? saved.rule : rule].name : ""}` }));
      saveRecords(rs); toast(`已记进我的记录（${nx.issue} 期，${nb === 3 ? 6 : 2} 元）`);
    } else if (act === "reset") { setParams({ play: 3, rule: "hot" }); render(el, new URLSearchParams({ play: 3, rule: "hot" })); }
    else if (act === "free1") freeGen(1);
    else if (act === "free5") freeGen(5);
  };
}
