// 03 历史开奖：全部历史、按期号 / 日期 / 号码筛选、看每期奖级、导出 CSV（Excel 能直接打开）
import { S, C, json, balls, tag, esc, table, download, csvCell, big, yuan, wdOf, dataURL, setParams, toast } from "../app.js";
import { frontShape } from "../stats.js";

let fullP = null;
const full = () => (fullP ||= json("draws_full.json").then((x) => new Map(x.draws.map((d, i) => [d.issue, { d, prev: i ? x.draws[i - 1] : null }]))));

export async function render(el, params) {
  const q = { issue: params.get("issue") || "", from: params.get("from") || "", to: params.get("to") || "", nums: params.get("nums") || "", zone: params.get("zone") || "any", era: params.get("era") || "" };
  let shownN = 50;
  const manual = new Set(S.manualUsed.map((d) => d[0]));
  const filt = () => {
    const want = (q.nums.match(/\d+/g) || []).map(Number).filter((n) => n >= 1 && n <= 35);
    return S.D.filter((d) => {
      if (q.issue && !d[0].startsWith(q.issue.trim())) return false;
      if (q.from && d[1] < q.from) return false;
      if (q.to && d[1] > q.to) return false;
      if (q.era && C.eraOf(S.eras, d[0]).id !== q.era) return false;
      if (want.length) { const f = d.slice(2, 7), b = d.slice(7, 9), pool = q.zone === "f" ? f : q.zone === "b" ? b : f.concat(b); if (!want.every((n) => pool.includes(n))) return false; }
      return true;
    }).reverse();
  };
  el.innerHTML = `
  <section class="card">
    <h2>历史开奖 <span class="right small muted">${S.official.length} 期 · ${S.official[0][1]} 起</span></h2>
    <div class="row">
      <input id="hIssue" placeholder="期号，如 26145 或 26" value="${esc(q.issue)}" style="width:150px" inputmode="numeric">
      <label class="small">从 <input id="hFrom" type="date" value="${esc(q.from)}"></label>
      <label class="small">到 <input id="hTo" type="date" value="${esc(q.to)}"></label>
    </div>
    <div class="row" style="margin-top:6px">
      <input id="hNums" placeholder="包含号码，如 07 21" value="${esc(q.nums)}" style="width:150px">
      <select id="hZone"><option value="any">前区或后区</option><option value="f"${q.zone === "f" ? " selected" : ""}>只看前区</option><option value="b"${q.zone === "b" ? " selected" : ""}>只看后区</option></select>
      <select id="hEra"><option value="">全部规则时期</option>${S.eras.map((e) => `<option value="${e.id}"${q.era === e.id ? " selected" : ""}>${esc(e.name)}</option>`).join("")}</select>
      <button data-act="search" class="primary">筛选</button><button data-act="clear">清空条件</button>
    </div>
    <div class="row" style="margin-top:8px"><button data-act="export">导出筛选结果（CSV）</button><a class="btn" href="${dataURL("draws.csv")}" download>下载全部（含销售额、奖池、各奖级）</a></div>
    <p class="tiny">CSV 带 BOM，Excel 双击就能打开，中文不会乱码。号码三个来源（乐彩网、500 彩票网、网易彩票）核对过；金额有出入的期在详情里标着"待确认"。</p>
  </section>
  <section class="card"><div id="hList"></div><div class="row" style="justify-content:center;margin-top:8px"><button data-act="more" id="hMore">再显示 50 期</button></div></section>
  <section class="card" id="hDetail" hidden></section>`;
  const list = () => {
    const rows = filt(), box = document.getElementById("hList");
    box.innerHTML = `<p class="small muted">符合条件 ${rows.length} 期</p>` + table(["期号", "日期", "号码", { t: "和值", r: 1 }, { t: "跨度", r: 1 }, "奇偶", ""], rows.slice(0, shownN).map((d) => {
      const s = frontShape(d.slice(2, 7));
      return { attrs: `class="click" data-issue="${d[0]}"`, cells: [d[0], `${d[1]} ${wdOf(d[1])}`, balls(d.slice(2, 7), d.slice(7, 9), { small: true }), s.sum, s.span, `${s.odd}:${5 - s.odd}`, manual.has(d[0]) ? tag("manual") : ""] };
    }));
    document.getElementById("hMore").hidden = rows.length <= shownN;
    return rows;
  };
  list();
  const detail = async (iss) => {
    const box = document.getElementById("hDetail"), m = await full(), x = m.get(iss);
    box.hidden = false;
    if (!x) { box.innerHTML = `<h2>${iss} 期</h2><p class="small muted">这一期是手动补充的，还没有官方的奖级数据。</p>`; box.scrollIntoView({ behavior: "smooth" }); return; }
    const d = x.d, era = S.eras.find((e) => e.id === d.era);
    box.innerHTML = `<h2>${d.issue} 期 · ${d.date} ${wdOf(d.date)} <span class="right">${d.check.status === "已核对" ? `<span class="tag t-frozen">已核对</span>` : `<span class="tag t-warn">${esc(d.check.status)}</span>`}</span></h2>
      <div class="big">${balls(d.f, d.b)}</div>
      <dl class="kv" style="margin-top:8px"><dt>出球顺序</dt><dd>${d.order ? d.order.map(C.pad2).join(" ") : "—"}${d.ballset ? `（第 ${d.ballset} 套球）` : ""}</dd>
      <dt>销售额</dt><dd>${big(d.sales)} 元${d.check.sales !== "一致" ? ` <span class="tag t-warn">${esc(d.check.sales)}</span>` : ""}</dd>
      <dt>奖池</dt><dd>${big(d.pool)} 元${d.check.pool !== "一致" ? ` <span class="tag t-warn">${esc(d.check.pool)}</span>` : ""}</dd>
      <dt>当期规则</dt><dd>${esc(era ? era.name : d.era)}${d.level ? `，固定奖${esc(d.level)}` : ""}</dd>
      <dt>号码来源</dt><dd>${esc((d.src.numbers || []).join("、"))}（${esc(d.check.numbers)}）</dd>
      <dt>获取 / 更新</dt><dd>${esc(d.fetched_at || "—")} / ${esc(d.updated_at || "—")}</dd></dl>
      ${table(["奖级", "中奖条件", { t: "注数", r: 1 }, { t: "单注奖金", r: 1 }, { t: "追加注数", r: 1 }, { t: "追加单注", r: 1 }], (era ? era.tiers : []).map((t, k) => {
        const v = d.tiers[k] || [null, null], a = d.addon && d.addon[k];
        return [t.name, t.match.map((mm) => `${mm[0]}+${mm[1]}`).join("、"), v[0] == null ? "—" : v[0].toLocaleString(), v[1] == null ? "—" : yuan(v[1]), a ? a[0].toLocaleString() : "—", a ? yuan(a[1]) : "—"];
      }))}
      <p class="small">奖级核对：${esc(d.check.tiers)}${d.notes && d.notes.length ? "<br>" + d.notes.map(esc).join("<br>") : ""}</p>`;
    box.scrollIntoView({ behavior: "smooth" });
  };
  const readQ = () => { q.issue = document.getElementById("hIssue").value.trim(); q.from = document.getElementById("hFrom").value; q.to = document.getElementById("hTo").value; q.nums = document.getElementById("hNums").value.trim(); q.zone = document.getElementById("hZone").value; q.era = document.getElementById("hEra").value; };
  el.onclick = async (e) => {
    const tr = e.target.closest("tr[data-issue]");
    if (tr) { el.querySelectorAll("tr.sel").forEach((x) => x.classList.remove("sel")); tr.classList.add("sel"); detail(tr.dataset.issue); return; }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "search") { readQ(); shownN = 50; setParams(Object.fromEntries(Object.entries(q).filter(([, v]) => v && v !== "any"))); list(); }
    else if (a.dataset.act === "clear") { setParams({}); render(el, new URLSearchParams()); }
    else if (a.dataset.act === "more") { shownN += 50; list(); }
    else if (a.dataset.act === "export") {
      readQ(); const rows = filt().reverse(), m = await full();
      const head = ["期号", "开奖日期", "前区1", "前区2", "前区3", "前区4", "前区5", "后区1", "后区2", "和值", "跨度", "销售额(元)", "奖池(元)", "规则时期", "一等奖注数", "一等奖单注奖金", "二等奖注数", "二等奖单注奖金", "校验状态", "备注"];
      const lines = [head.join(",")].concat(rows.map((d) => { const x = m.get(d[0]), r = x && x.d, s = frontShape(d.slice(2, 7)); return [d[0], d[1], ...d.slice(2, 9), s.sum, s.span, r ? r.sales : "", r ? r.pool : "", r ? r.era : "", r && r.tiers[0] ? r.tiers[0][0] : "", r && r.tiers[0] ? r.tiers[0][1] : "", r && r.tiers[1] ? r.tiers[1][0] : "", r && r.tiers[1] ? r.tiers[1][1] : "", r ? r.check.status : "手动补充·未核对", r && r.notes ? r.notes.join("；") : ""].map(csvCell).join(","); }));
      download(`大乐透开奖_${rows.length ? rows[0][0] + "-" + rows[rows.length - 1][0] : "空"}.csv`, "\ufeff" + lines.join("\r\n"), "text/csv");
      toast(`已导出 ${rows.length} 期`);
    }
  };
  el.onchange = (e) => { if (e.target.matches("#hFrom,#hTo,#hZone,#hEra")) { readQ(); shownN = 50; list(); } };
  if (q.issue && /^\d{5}$/.test(q.issue)) detail(q.issue);
}
