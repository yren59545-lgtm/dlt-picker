// 08 我的记录：录入实际购买的号、自动核对开奖、累计投入/奖金/盈亏、预算提醒、备份和恢复。只存在这台设备的浏览器里。
import { S, C, json, balls, tag, esc, table, toast, yuan, store, download, nextInfo, tm, pickText, ask } from "../app.js";
import { loadRecords, saveRecords, newRecord, betsOf, costOf, settleRecord, validRecordPick } from "../records.js";

let fullP = null;
const fullMap = () => (fullP ||= json("draws_full.json").then((x) => new Map(x.draws.map((d, i) => [d.issue, { d, prevPool: i ? x.draws[i - 1].pool : null }]))));
function parseAny(text) {
  const t = String(text).replace(/[，、]/g, " ");
  const [a, b] = t.includes("+") ? t.split("+") : t.includes("|") ? t.split("|") : [null, null];
  if (a == null) { const p = C.parsePick(t, 2, 3); return p; }
  const f = (a.match(/\d+/g) || []).map(Number).sort((x, y) => x - y), bb = (b.match(/\d+/g) || []).map(Number).sort((x, y) => x - y);
  return validRecordPick(f, bb) ? { f, b: bb } : null;
}

export async function render(el) {
  const nx = nextInfo(), rs = loadRecords(), m = await fullMap();
  const drawn = new Map(S.D.map((d) => [d[0], d]));
  const budget = store.get("budget", { month: 0 });
  const month = new Date(Date.now() + C.BJ).toISOString().slice(0, 7);
  const rows = rs.slice().sort((a, b) => (a.issue < b.issue ? 1 : a.issue > b.issue ? -1 : a.created < b.created ? 1 : -1)).map((r) => {
    const x = m.get(r.issue), d = drawn.get(r.issue);
    if (!d) return { r, state: "未开奖" };
    const rec = x ? x.d : { issue: r.issue, f: d.slice(2, 7), b: d.slice(7, 9), tiers: [], addon: [] };
    const st = settleRecord(r, rec, x ? x.prevPool : null);
    return { r, st, rec, state: x && x.d.check.tiers === "待公布" ? "待公布" : x ? "已开奖" : "手动补充的开奖" };
  });
  const bought = rows.filter((x) => x.r.bought), cost = bought.reduce((a, x) => a + (x.r.cost || 0), 0), prize = bought.reduce((a, x) => a + (x.st ? x.st.prize : 0), 0);
  const pend = bought.filter((x) => x.state === "未开奖").length, unk = bought.filter((x) => x.st && (x.st.unknown || x.st.addonUnknown)).length;
  const monthCost = bought.filter((x) => (x.r.date || "").slice(0, 7) === month).reduce((a, x) => a + (x.r.cost || 0), 0);
  const over = budget.month > 0 && monthCost > budget.month;
  const v1 = (() => { try { return { my: JSON.parse(localStorage.getItem("dlt_mypicks_v1") || "{}"), der: JSON.parse(localStorage.getItem("dlt_derived_v1") || "{}"), extra: JSON.parse(localStorage.getItem("dlt_extra_draws_v1") || "[]") }; } catch { return null; } })();
  const v1n = v1 ? Object.keys(v1.my || {}).length + Object.keys(v1.der || {}).length + (v1.extra || []).length : 0;

  el.innerHTML = `
  <div class="alert ok" style="margin-bottom:10px">这些记录只存在这台设备的浏览器里，不上传到任何地方（包括公开的 GitHub 仓库）。换手机或清浏览器数据前，请先"导出备份"。</div>
  ${over ? `<div class="alert bad" style="margin-bottom:10px">本月（${month}）已记录投入 ${yuan(monthCost)}，超过了你设的预算 ${yuan(budget.month)}。</div>` : ""}
  <section class="card">
    <h2>累计（只算"已实际购买"的）</h2>
    <div class="stats"><div class="stat"><b>${yuan(cost)}</b><span>累计投入</span></div><div class="stat"><b>${yuan(prize)}</b><span>累计奖金${unk ? `（${unk} 条有金额待公布）` : ""}</span></div><div class="stat"><b class="${prize - cost >= 0 ? "st-good" : "st-bad"}">${yuan(prize - cost)}</b><span>累计盈亏</span></div><div class="stat"><b>${pend}</b><span>条等待开奖</span></div></div>
    <div class="row" style="margin-top:10px"><label class="small">每月预算提醒 <input id="bud" type="number" min="0" step="10" style="width:110px" value="${budget.month || ""}" placeholder="不设"> 元</label><button data-act="budget">保存预算</button><span class="tiny">本月已记录 ${yuan(monthCost)}。只做提醒，不会建议你加注或追号。</span></div>
  </section>
  <section class="card">
    <h2>录入一笔 ${tag("mine")}</h2>
    <div class="row"><label class="small">期号 <input id="mIssue" value="${nx.issue}" style="width:90px" inputmode="numeric"></label><label class="small">购买日期 <input id="mDate" type="date" value="${new Date(Date.now() + C.BJ).toISOString().slice(0, 10)}"></label></div>
    <div class="row" style="margin-top:6px"><input id="mNums" placeholder="号码：01 05 12 23 30 + 02 08（复式就多写几个）" style="flex:1;min-width:240px"></div>
    <div class="row" style="margin-top:6px"><label class="small">倍数 <input id="mMulti" type="number" min="1" max="99" value="1" style="width:64px"></label><label class="small"><input id="mAddon" type="checkbox"> 追加</label><label class="small">金额 <input id="mCost" type="number" min="0" style="width:90px" placeholder="自动算"> 元</label><label class="small"><input id="mBought" type="checkbox" checked> 已实际购买</label></div>
    <div class="row" style="margin-top:6px"><input id="mNote" placeholder="备注（可不填）" style="flex:1;min-width:200px"><button data-act="add" class="primary">保存</button></div>
    <p class="tiny" id="mHint">前区 5–20 个、后区 2–12 个。金额不填就按注数 × 2 元（追加 3 元）× 倍数算。没勾"已实际购买"的只当计划，不算进累计。</p>
  </section>
  <section class="card">
    <h2>记录 <span class="right small muted">${rs.length} 条</span></h2>
    ${rows.length ? table(["期号", "号码", "注数 / 金额", "状态", "命中 / 奖级", { t: "奖金", r: 1 }, ""], rows.map(({ r, st, state }) => ({ attrs: `data-id="${r.id}"`, cells: [
      `${r.issue}<div class="tiny">${esc(r.date || "")}</div>`,
      `${balls(r.f, r.b, { small: true, hitF: st ? st.hitF : [], hitB: st ? st.hitB : [], mark: !!st })}<div class="tiny">${r.bought ? "已买" : "计划"}${r.multi > 1 ? ` · ${r.multi} 倍` : ""}${r.addon ? " · 追加" : ""} · ${esc(r.src || "")}${r.note ? " · " + esc(r.note) : ""}</div>`,
      `${betsOf(r) * (r.multi || 1)} 注 / ${yuan(r.cost)}`,
      state === "未开奖" ? `<span class="muted">未开奖</span>` : state === "待公布" ? `<span class="st-warn">浮动奖待公布</span>` : state === "手动补充的开奖" ? tag("manual") : "已开奖",
      st ? `前 ${st.h} + 后 ${st.g}<div class="tiny">${Object.entries(st.tiers).map(([k, v]) => `${k}×${v}`).join("、") || "未中奖"}${st.unknown ? "（有浮动奖金额未知）" : ""}${st.addonUnknown ? "（追加部分未计入）" : ""}</div>` : "—",
      st ? yuan(st.prize) : "—",
      `<button class="cbtn" data-act="toggle">${r.bought ? "改成计划" : "改成已买"}</button> <button class="cbtn danger" data-act="del">删除</button>`] }))) : `<p class="small muted">还没有记录。在"本期选号"点"我买了这组"，或者在上面录入。</p>`}
  </section>
  <section class="card">
    <h2>备份和恢复</h2>
    <div class="row"><button data-act="export">导出备份（JSON 文件）</button><label class="btn">导入备份<input id="imp" type="file" accept=".json,application/json" hidden></label>${v1n ? `<button data-act="v1">导入旧版选号器里的 ${v1n} 条数据</button>` : ""}</div>
    <p class="tiny">备份包括：购买记录、保存的号、预算、本机随机串、手动补充的开奖。导入时会和现有记录合并（同一条不会重复）。</p>
  </section>`;

  const upd = () => {
    const p = parseAny(document.getElementById("mNums").value), hint = document.getElementById("mHint");
    if (!p) return;
    const r = { f: p.f, b: p.b, multi: Number(document.getElementById("mMulti").value) || 1, addon: document.getElementById("mAddon").checked };
    hint.textContent = `${betsOf(r) * r.multi} 注，${costOf(r)} 元。`;
  };
  el.oninput = (e) => { if (e.target.matches("#mNums,#mMulti")) upd(); };
  el.onchange = async (e) => {
    if (e.target.id === "mAddon") upd();
    if (e.target.id === "imp" && e.target.files[0]) {
      try {
        const data = JSON.parse(await e.target.files[0].text());
        if (!data || data.app !== "dlt-picker-v2") throw new Error("不是这个网站导出的备份文件");
        const cur = loadRecords(), ids = new Set(cur.map((r) => r.id)), add = (data.records || []).filter((r) => r && r.id && !ids.has(r.id) && validRecordPick(r.f || [], r.b || []));
        saveRecords(cur.concat(add));
        for (const k of ["saved", "budget", "salt", "nonce", "manual_draws"]) if (data[k] != null && store.get(k) == null) store.set(k, data[k]);
        toast(`导入了 ${add.length} 条记录`); render(el);
      } catch (err) { toast(`导入失败：${err.message}`); }
    }
  };
  el.onclick = async (e) => {
    const a = e.target.closest("[data-act]");
    if (!a) return;
    const act = a.dataset.act, cur = loadRecords();
    if (act === "budget") { store.set("budget", { month: Math.max(0, Number(document.getElementById("bud").value) || 0) }); toast("已保存"); render(el); }
    else if (act === "add") {
      const issue = document.getElementById("mIssue").value.trim(), p = parseAny(document.getElementById("mNums").value);
      if (!/^\d{5}$/.test(issue)) { toast("期号是 5 位数字，比如 26146"); return; }
      if (!p) { toast("号码不对：前区 5–20 个（1–35），后区 2–12 个（1–12），中间用 + 隔开"); return; }
      const multi = Math.max(1, Math.min(99, Number(document.getElementById("mMulti").value) || 1)), addon = document.getElementById("mAddon").checked, c = document.getElementById("mCost").value;
      cur.push(newRecord({ issue, f: p.f, b: p.b, multi, addon, bought: document.getElementById("mBought").checked, date: document.getElementById("mDate").value, note: document.getElementById("mNote").value.trim(), cost: c === "" ? undefined : Math.max(0, Number(c)) }));
      saveRecords(cur); toast("已保存"); render(el);
    } else if (act === "del" || act === "toggle") {
      const id = a.closest("tr").dataset.id, i = cur.findIndex((r) => r.id === id);
      if (i < 0) return;
      if (act === "del") { if (!(await ask(`删除 ${cur[i].issue} 期这条记录：${pickText(cur[i])}？删除后找不回来（除非有备份）。`, "删除"))) return; cur.splice(i, 1); }
      else cur[i].bought = !cur[i].bought;
      saveRecords(cur); render(el);
    } else if (act === "export") {
      const out = { app: "dlt-picker-v2", exported_at: new Date().toISOString(), records: loadRecords() };
      for (const k of ["saved", "budget", "salt", "nonce", "manual_draws"]) out[k] = store.get(k, null);
      download(`大乐透我的记录_${new Date(Date.now() + C.BJ).toISOString().slice(0, 10)}.json`, JSON.stringify(out, null, 1), "application/json");
    } else if (act === "v1") {
      const ids = new Set(cur.map((r) => `${r.issue}|${r.f.join()}|${r.b.join()}`)); let n = 0;
      for (const [iss, p] of Object.entries(v1.my || {})) if (p && validRecordPick(p.f || [], p.b || []) && !ids.has(`${iss}|${p.f.join()}|${p.b.join()}`)) { cur.push(newRecord({ issue: iss, f: p.f, b: p.b, bought: true, src: "旧版导入", date: (S.D.find((d) => d[0] === iss) || [])[1] })); n++; }
      saveRecords(cur);
      const saved = store.get("saved", {});
      for (const [iss, p] of Object.entries(v1.der || {})) if (p && p.f && p.b && !saved[`${iss}|${p.b.length}`]) saved[`${iss}|${p.b.length}`] = { f: p.f, b: p.b, rule: "旧版推算", base: "v1", at: tm(new Date().toISOString()) };
      store.set("saved", saved);
      const man = store.get("manual_draws", []), have = new Set(man.map((x) => x[0]));
      for (const row of v1.extra || []) if (Array.isArray(row) && row.length === 9 && !have.has(row[0])) man.push(row);
      store.set("manual_draws", man);
      toast(`从旧版导入了 ${n} 条购买记录`); render(el);
    }
  };
}
