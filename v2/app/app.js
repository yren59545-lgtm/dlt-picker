// V2 前端入口：读数据、页面切换、本机存储、公共小工具。各页面在 pages/ 下，用到时才加载。
// 所有统计都在浏览器里用 data/ 下的真实数据现算，页面上不写死任何结论。
import * as C from "./core.js";
export { C };

// ---------------------------------------------------------------- 数据
const DATA = new URL("../data/", import.meta.url);
const memo = new Map();
export function json(path) {
  if (!memo.has(path)) {
    const p = fetch(new URL(path, DATA), { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(`读不到 ${path}（${r.status}）`); return r.json(); });
    memo.set(path, p);
    p.catch(() => memo.delete(path));
  }
  return memo.get(path);
}
export async function jsonOr(path, fallback) { try { return await json(path); } catch { return fallback; } }
export async function text(path) { const r = await fetch(new URL(path, DATA), { cache: "no-cache" }); if (!r.ok) throw new Error(`读不到 ${path}（${r.status}）`); return r.text(); }
// 页面内的确认框（系统 confirm 在一些手机浏览器和预览环境里会被拦）
export function ask(msg, ok = "确定") {
  return new Promise((res) => {
    const d = document.createElement("div");
    d.className = "dlg";
    d.innerHTML = `<div class="dlg-box" role="dialog" aria-modal="true"><p></p><div class="row"><button class="danger" data-v="1"></button><button data-v="0">取消</button></div></div>`;
    d.querySelector("p").textContent = msg; d.querySelector('[data-v="1"]').textContent = ok;
    const done = (v) => { document.removeEventListener("keydown", key); d.remove(); res(v); };
    const key = (e) => { if (e.key === "Escape") done(false); };
    d.onclick = (e) => { const b = e.target.closest("button"); if (b) done(b.dataset.v === "1"); else if (e.target === d) done(false); };
    document.addEventListener("keydown", key);
    document.body.appendChild(d); d.querySelector('[data-v="0"]').focus();
  });
}
export const dataURL = (p) => new URL(p, DATA).href;

// S.D：开奖数组 [期号, 日期, 前区 5 个, 后区 2 个]，官方数据 + 本机手动补充（只补官方数据之后的期）
export const S = { D: [], N: 0, official: [], meta: null, eras: null, closed: [], status: null, manualUsed: [], manualConflicts: [] };

// ---------------------------------------------------------------- 本机存储（只在这台设备的浏览器里，不上传）
const PFX = "dlt2_";
export const store = {
  get(k, d) { try { const v = localStorage.getItem(PFX + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(PFX + k, JSON.stringify(v)); return true; } catch { toast("浏览器不让保存（可能是无痕模式或空间满了）"); return false; } },
  del(k) { try { localStorage.removeItem(PFX + k); } catch { /* 忽略 */ } },
  keys() { try { return Object.keys(localStorage).filter((k) => k.startsWith(PFX)).map((k) => k.slice(PFX.length)); } catch { return []; } },
};

export function applyManual() {
  const off = S.official, byIssue = new Map(off.map((d) => [d[0], d]));
  const man = (store.get("manual_draws", []) || []).filter((m) => Array.isArray(m) && m.length === 9).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const extra = [], conflicts = [];
  let last = off[off.length - 1];
  for (const m of man) {
    const o = byIssue.get(m[0]);
    if (o) { if (o.slice(2).join() !== m.slice(2).join() || o[1] !== m[1]) conflicts.push({ manual: m, official: o }); continue; }
    if (m[0] <= last[0]) continue;
    const nx = C.nextDraws(last[0], last[1], 1, S.closed)[0];
    if (m[0] !== nx.issue) continue; // 只接受紧接着的下一期
    extra.push(m); last = m;
  }
  S.D = off.concat(extra); S.N = S.D.length; S.manualUsed = extra; S.manualConflicts = conflicts;
}
export function nextInfo() {
  const last = S.D[S.N - 1], nx = C.nextDraws(last[0], last[1], 1, S.closed)[0];
  return { ...nx, weekday: C.WD[nx.wd], drawAt: C.drawUTC(nx.date), closeAt: C.closeUTC(nx.date) };
}
export const lastDraw = () => S.D[S.N - 1];
export const fOf = (d) => [d[2], d[3], d[4], d[5], d[6]];
export const bOf = (d) => [d[7], d[8]];

// 撞号模型（给某一年用的正式模型）、M14 权重：页面需要时再读
export async function crowdModelFor(year) {
  const wf = await jsonOr("models/crowd_wf.json", null);
  if (!wf) return null;
  return wf.entries.find((e) => e.family === wf.champion.family && e.test_year === Number(year)) || null;
}
export async function crowdEnv(end) {
  // end 之前的数据算上下文；模型用 end 那一期所在年份的版本
  const D = S.D, nx = end >= S.N ? nextInfo() : { date: D[end][1], issue: D[end][0] };
  const model = await crowdModelFor(nx.date.slice(0, 4));
  if (!model) return { model: null, scorer: null, dist: null, year: nx.date.slice(0, 4) };
  const scorer = C.makeScorer(model, C.crowdContext(D, end));
  return { model, scorer, dist: { 2: C.crowdDist(scorer, 2), 3: C.crowdDist(scorer, 3) }, year: nx.date.slice(0, 4) };
}

// ---------------------------------------------------------------- 小工具
export const pad2 = C.pad2;
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export function balls(f, b, o = {}) {
  const hf = new Set(o.hitF || []), hb = new Set(o.hitB || []), mark = !!o.mark;
  const one = (n, z, hs) => `<i class="ball ${z}${hs.has(n) ? " hit" : mark ? " miss" : ""}">${pad2(n)}</i>`;
  return `<span class="balls${o.small ? " sm" : ""}${o.big ? " big" : ""}">${f.map((n) => one(n, "f", hf)).join("")}<i class="plus">+</i>${b.map((n) => one(n, "b", hb)).join("")}</span>`;
}
export const pickText = (p) => `${p.f.map(pad2).join(" ")} + ${p.b.map(pad2).join(" ")}`;
export const yuan = (x) => (x == null || !isFinite(x) ? "—" : `${Math.round(x).toLocaleString("zh-CN")} 元`);
export const big = (x) => (x == null ? "—" : x >= 1e8 ? `${(x / 1e8).toFixed(2)} 亿` : x >= 1e4 ? `${(x / 1e4).toFixed(1)} 万` : String(x));
export const pct = (x, d = 1) => (x == null || !isFinite(x) ? "—" : `${(x * 100).toFixed(d)}%`);
export const fx = (x, d = 3) => (x == null || !isFinite(x) ? "—" : Number(x).toFixed(d));
export function pv(p) { if (p == null || !isFinite(p)) return "—"; if (p < 0.0001) return "<0.0001"; return p < 0.01 ? p.toFixed(4) : p.toFixed(3); }
export const tm = (iso) => (iso ? String(iso).replace("T", " ").slice(0, 16) : "—");
export const wdOf = (date) => C.WD[new Date(date + "T00:00:00Z").getUTCDay()];
const TAGS = { sim: ["历史模拟", "t-sim", "用历史开奖回头算的（walk-forward：每期只用当时以前的数据），不是开奖前真的冻结过"], frozen: ["开奖前冻结", "t-frozen", "开奖前就生成并封存的号，封存后不能改，指纹可查"], mine: ["我的号码", "t-mine", "你自己录入或保存的号，只存在这台设备的浏览器里"], next: ["未开奖模拟", "t-next", "给还没开奖的下一期推算的号，只是模拟"], manual: ["手动补充·未核对", "t-warn", "你在本机手动补充的开奖号，官方数据更新后自动以官方为准"] };
export const tag = (k) => `<span class="tag ${TAGS[k][1]}" data-tip="${esc(TAGS[k][2])}">${TAGS[k][0]}</span>`;
export const seg = (name, opts, val) => `<div class="seg" data-seg="${name}" role="group">${opts.map(([v, l]) => `<button type="button" data-v="${esc(v)}" class="${String(v) === String(val) ? "on" : ""}" aria-pressed="${String(v) === String(val)}">${l}</button>`).join("")}</div>`;
export function table(heads, rows, o = {}) {
  const th = heads.map((h) => (typeof h === "string" ? `<th>${h}</th>` : `<th class="${h.r ? "r" : ""}">${h.t}</th>`)).join("");
  const r = heads.map((h) => (typeof h === "object" && h.r ? "r" : ""));
  return `<div class="tw"><table${o.cls ? ` class="${o.cls}"` : ""}><thead><tr>${th}</tr></thead><tbody>${rows.map((row) => `<tr${row.attrs ? " " + row.attrs : ""}>${(row.cells || row).map((c, i) => `<td class="${r[i]}">${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
let toastT = 0;
export function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2200);
}
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast("已复制"); return; } catch { /* 退回老办法 */ }
  const ta = document.createElement("textarea");
  ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select();
  try { document.execCommand("copy"); toast("已复制"); } catch { toast("复制失败，请长按号码手动复制"); }
  ta.remove();
}
export function download(name, content, type = "text/plain") {
  const blob = new Blob([content], { type: `${type};charset=utf-8` }), a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
export function csvCell(v) { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
export function countdown(ms) {
  if (ms <= 0) return "已到时间";
  const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return `${d ? d + " 天 " : ""}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`;
}
export function errBox(e) { return `<div class="alert bad">出错了：${esc(e && e.message ? e.message : e)}</div>`; }
// 选号格子（前区 35 + 后区 12），onChange 回传 {f, b}
export function pickerHTML(id, sel = { f: [], b: [] }, maxB = 3) {
  const f = new Set(sel.f), b = new Set(sel.b);
  return `<div class="stack" data-picker="${id}" data-maxb="${maxB}"><div class="tiny">前区 · 选 5 个</div><div class="pgrid">${Array.from({ length: 35 }, (_, i) => i + 1).map((n) => `<button type="button" class="f${f.has(n) ? " on" : ""}" data-pn="f${n}" aria-pressed="${f.has(n)}">${pad2(n)}</button>`).join("")}</div>
  <div class="tiny">后区 · 选 2 个（5+3 复式选 3 个）</div><div class="pgrid b">${Array.from({ length: 12 }, (_, i) => i + 1).map((n) => `<button type="button" class="b${b.has(n) ? " on" : ""}" data-pn="b${n}" aria-pressed="${b.has(n)}">${pad2(n)}</button>`).join("")}</div></div>`;
}
export function readPicker(root, id) {
  const el = root.querySelector(`[data-picker="${id}"]`);
  const on = [...el.querySelectorAll("button.on")].map((x) => x.dataset.pn);
  return { f: on.filter((x) => x[0] === "f").map((x) => +x.slice(1)).sort((a, b) => a - b), b: on.filter((x) => x[0] === "b").map((x) => +x.slice(1)).sort((a, b) => a - b) };
}
export function togglePicker(btn) {
  const el = btn.closest("[data-picker]"), z = btn.dataset.pn[0], max = z === "f" ? 5 : +el.dataset.maxb;
  const on = el.querySelectorAll(`button.on.${z}`).length;
  if (!btn.classList.contains("on") && on >= max) { toast(z === "f" ? "前区最多选 5 个" : `后区最多选 ${max} 个`); return; }
  btn.classList.toggle("on"); btn.setAttribute("aria-pressed", btn.classList.contains("on"));
}

// ---------------------------------------------------------------- 页面切换
export const PAGES = [["home", "首页总览"], ["pick", "本期选号"], ["history", "历史开奖"], ["trend", "走势分析"], ["crowd", "撞号分析"], ["lab", "策略排行"], ["review", "开奖复盘"], ["mine", "我的记录"], ["admin", "系统管理"]];
function parseHash() {
  const h = location.hash.replace(/^#\/?/, ""), i = h.indexOf("?"), p = i >= 0 ? h.slice(0, i) : h;
  return { page: PAGES.some((x) => x[0] === p) ? p : "home", params: new URLSearchParams(i >= 0 ? h.slice(i + 1) : "") };
}
export function go(page, params) { location.hash = `#/${page}${params ? "?" + new URLSearchParams(params) : ""}`; }
export function setParams(params) { const { page } = parseHash(); history.replaceState(null, "", `#/${page}?${new URLSearchParams(params)}`); }
let curPage = null, timers = [];
export function every(ms, fn) { const t = setInterval(fn, ms); timers.push(t); return t; }
async function route() {
  const { page, params } = parseHash(), view = document.getElementById("view");
  for (const t of timers) clearInterval(t);
  timers = [];
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.p === page));
  const navA = document.querySelector(`#nav a[data-p="${page}"]`);
  if (navA) navA.scrollIntoView({ block: "nearest", inline: "nearest" });
  view.onclick = view.onchange = view.oninput = view.onsubmit = null;
  if (page !== curPage) { view.innerHTML = `<p class="muted">正在加载…</p>`; window.scrollTo(0, 0); }
  curPage = page;
  document.title = `${PAGES.find((x) => x[0] === page)[1]} · 大乐透选号器 V2`;
  try { const mod = await import(`./pages/${page}.js`); await mod.render(view, params); }
  catch (e) { console.error(e); view.innerHTML = errBox(e); }
}
export const rerender = () => route();

// 提示框：鼠标悬停或手指点一下带 data-tip 的元素
function tipInit() {
  const tip = document.getElementById("tip");
  let cur = null;
  const show = (el, x, y) => {
    cur = el; tip.textContent = el.dataset.tip; tip.hidden = false;
    const r = tip.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
    tip.style.left = `${Math.max(6, Math.min(vw - r.width - 6, x + 12))}px`;
    tip.style.top = `${y + 16 + r.height > vh ? y - r.height - 10 : y + 16}px`;
  };
  document.addEventListener("pointermove", (e) => { const el = e.target.closest && e.target.closest("[data-tip]"); if (el && e.pointerType === "mouse") show(el, e.clientX, e.clientY); else if (!el && cur && e.pointerType === "mouse") { tip.hidden = true; cur = null; } });
  document.addEventListener("pointerdown", (e) => { const el = e.target.closest && e.target.closest("[data-tip]"); if (el && e.pointerType !== "mouse") show(el, e.clientX, e.clientY); else if (!el) { tip.hidden = true; cur = null; } });
  window.addEventListener("scroll", () => { tip.hidden = true; cur = null; }, { passive: true });
}
// 图表下面的"看表格"按钮（所有页面通用）
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("[data-toggle-table]");
  if (!b) return;
  const box = b.closest(".chartbox"), t = box.querySelector(".ctable"), c = box.querySelector(".cfig");
  const showT = t.hidden; t.hidden = !showT; c.hidden = showT; b.textContent = showT ? "看图" : "看表格";
});

async function boot() {
  document.getElementById("nav").innerHTML = PAGES.map(([p, n]) => `<a href="#/${p}" data-p="${p}">${n}</a>`).join("");
  tipInit();
  try {
    const [draws, rules, cal, status] = await Promise.all([json("draws.json"), json("rules.json"), jsonOr("calendar.json", { closed: [] }), jsonOr("status.json", null)]);
    S.meta = draws; S.official = draws.draws; S.eras = rules.eras; S.closed = cal.closed || []; S.status = status;
    applyManual();
    const l = S.D[S.N - 1];
    document.getElementById("sync").textContent = `数据到 ${l[0]} 期${S.manualUsed.length ? "（含手动补充）" : ""}`;
  } catch (e) { document.getElementById("view").innerHTML = errBox(e); return; }
  window.addEventListener("hashchange", route);
  route();
}
boot();
