// 简单的 SVG 图：柱状图、折线图、热力图。都带悬停提示（data-tip），都能切换成表格看。
import { esc, table } from "./app.js";

const W = 640;
const niceMax = (v) => { if (!(v > 0)) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; };
const fmtTick = (v) => (Math.abs(v) >= 10000 ? `${(v / 10000).toFixed(v % 10000 ? 1 : 0)}万` : Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 1 ? 2 : 1));

// 外框：图 + 表格切换按钮
export function box(fig, tbl, o = {}) {
  return `<div class="chartbox">${o.title ? `<div class="row between"><div class="small"><b>${o.title}</b>${o.sub ? ` <span class="muted">${o.sub}</span>` : ""}</div><button type="button" class="cbtn" data-toggle-table>看表格</button></div>` : `<div class="row" style="justify-content:flex-end"><button type="button" class="cbtn" data-toggle-table>看表格</button></div>`}
  <div class="cfig">${fig}</div><div class="ctable" hidden>${tbl}</div>${o.legend ? `<div class="legend">${o.legend}</div>` : ""}${o.note ? `<p class="tiny">${o.note}</p>` : ""}</div>`;
}

// 柱状图。values 可以有负数（自相关），ref = 参考线（如理论期望），band = [lo, hi] 的灰带
export function bars(o) {
  const { labels, values } = o, n = values.length, H = o.height || 180, pad = { l: 36, r: 6, t: 8, b: 22 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b, hasNeg = values.some((v) => v < 0) || (o.band && o.band[0] < 0);
  const mx = niceMax(Math.max(...values.map(Math.abs), o.ref || 0, o.band ? Math.abs(o.band[1]) : 0, 1e-9) * 1.05), mn = hasNeg ? -mx : 0;
  const y = (v) => pad.t + ih - ((v - mn) / (mx - mn)) * ih, bw = iw / n, gap = Math.min(2, bw * 0.25);
  const ticks = hasNeg ? [-mx, 0, mx] : [0, mx / 2, mx];
  let s = ticks.map((t) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}"/><text x="${pad.l - 4}" y="${y(t) + 4}" text-anchor="end">${fmtTick(t)}</text>`).join("");
  if (o.band) s += `<rect class="band" x="${pad.l}" width="${iw}" y="${y(o.band[1])}" height="${Math.max(0, y(o.band[0]) - y(o.band[1]))}"/>`;
  const every = Math.ceil(n / (o.maxLabels || 18));
  values.forEach((v, i) => {
    const x = pad.l + i * bw + gap / 2, y0 = y(Math.max(0, v)), h = Math.abs(y(v) - y(0)), col = o.color ? o.color(i, v) : "var(--s1)";
    const tip = o.tip ? o.tip(i, v) : `${labels[i]}：${v}`;
    s += `<rect x="${x}" y="${y0}" width="${Math.max(1, bw - gap)}" height="${Math.max(0.5, h)}" rx="${bw > 8 ? 2 : 0}" fill="${col}"/>`;
    s += `<rect class="hitbox" x="${pad.l + i * bw}" y="${pad.t}" width="${bw}" height="${ih}" data-tip="${esc(tip)}"/>`;
    if (i % every === 0) s += `<text x="${pad.l + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${labels[i]}</text>`;
  });
  if (o.ref != null) s += `<line class="ref" x1="${pad.l}" x2="${W - pad.r}" y1="${y(o.ref)}" y2="${y(o.ref)}"/>`;
  s += `<line class="ax" x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.aria || "柱状图")}">${s}</svg></figure>`;
}

// 折线图。series = [{name, values, color}]；refs = [{v, label}] 水平参考线；band = [lo, hi]
export function lines(o) {
  const { x, series } = o, n = x.length, H = o.height || 190, pad = { l: 36, r: 8, t: 8, b: 22 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const all = series.flatMap((s) => s.values).filter((v) => v != null && isFinite(v)).concat((o.refs || []).map((r) => r.v), o.band || []);
  let lo = o.min != null ? o.min : Math.min(...all), hi = o.max != null ? o.max : Math.max(...all);
  if (hi === lo) { hi += 1; lo -= 1; }
  const padv = (hi - lo) * 0.06; if (o.min == null) lo -= padv; if (o.max == null) hi += padv;
  const X = (i) => pad.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw), Y = (v) => pad.t + ih - ((v - lo) / (hi - lo)) * ih;
  let s = "";
  for (const t of [lo, (lo + hi) / 2, hi]) s += `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${pad.l - 4}" y="${Y(t) + 4}" text-anchor="end">${fmtTick(Math.round(t * 100) / 100)}</text>`;
  if (o.band) s += `<rect class="band" x="${pad.l}" width="${iw}" y="${Y(o.band[1])}" height="${Math.max(0, Y(o.band[0]) - Y(o.band[1]))}"/>`;
  for (const r of o.refs || []) s += `<line class="ref" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(r.v)}" y2="${Y(r.v)}"/>`;
  series.forEach((sr) => {
    let d = "", pen = false;
    sr.values.forEach((v, i) => { if (v == null || !isFinite(v)) { pen = false; return; } d += `${pen ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; pen = true; });
    s += `<path d="${d}" fill="none" stroke="${sr.color || "var(--s1)"}" stroke-width="${n > 150 ? 1.2 : 2}" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (n <= 60) sr.values.forEach((v, i) => { if (v != null) s += `<circle cx="${X(i)}" cy="${Y(v)}" r="2.5" fill="${sr.color || "var(--s1)"}"/>`; });
  });
  const step = iw / Math.max(1, n - 1), every = Math.ceil(n / 8);
  for (let i = 0; i < n; i++) {
    const tip = `${x[i]}\n${series.map((sr) => `${sr.name}：${sr.values[i] == null ? "—" : sr.values[i]}`).join("\n")}`;
    s += `<rect class="hitbox" x="${X(i) - step / 2}" y="${pad.t}" width="${Math.max(step, 2)}" height="${ih}" data-tip="${esc(tip)}"/>`;
    if ((i % every === 0 && n - 1 - i >= every) || i === n - 1) s += `<text x="${X(i)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${x[i]}</text>`;
  }
  s += `<line class="ax" x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih}" y2="${pad.t + ih}"/>`;
  return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.aria || "折线图")}">${s}</svg></figure>`;
}
export const legend = (items) => items.map(([name, color, dash]) => `<span><i class="${dash ? "dash" : ""}" style="${dash ? "" : `background:${color}`}"></i>${name}</span>`).join("");

// 热力图：n×m 格，value(i,j) → 数值；单一蓝色由浅到深
export function heat(o) {
  const { rows, cols } = o, cw = Math.min(16, (W - 30) / cols.length), H = 22 + rows.length * cw, pad = { l: 24, t: 18 };
  const vals = []; for (let i = 0; i < rows.length; i++) for (let j = 0; j < cols.length; j++) { const v = o.value(i, j); if (v != null) vals.push(v); }
  const lo = o.min != null ? o.min : Math.min(...vals), hi = o.max != null ? o.max : Math.max(...vals);
  const steps = ["var(--seq0)", "var(--seq1)", "var(--seq2)", "var(--seq3)", "var(--seq4)", "var(--seq5)"];
  const col = (v) => steps[Math.min(5, Math.max(0, Math.floor(((v - lo) / Math.max(1e-9, hi - lo)) * 5.999)))];
  let s = "";
  cols.forEach((c, j) => { if (j % (o.every || 1) === 0) s += `<text x="${pad.l + j * cw + cw / 2}" y="12" text-anchor="middle">${c}</text>`; });
  rows.forEach((r, i) => {
    if (i % (o.every || 1) === 0) s += `<text x="${pad.l - 3}" y="${pad.t + i * cw + cw * 0.72}" text-anchor="end">${r}</text>`;
    cols.forEach((c, j) => {
      const v = o.value(i, j);
      if (v == null) return;
      s += `<rect x="${pad.l + j * cw + 0.5}" y="${pad.t + i * cw + 0.5}" width="${cw - 1}" height="${cw - 1}" rx="1.5" fill="${col(v)}" data-tip="${esc(o.tip ? o.tip(i, j, v) : `${r} × ${c}：${v}`)}"/>`;
    });
  });
  const lw = pad.l + cols.length * cw;
  return `<figure class="chart"><svg viewBox="0 0 ${Math.max(lw + 4, 200)} ${H}" role="img" aria-label="${esc(o.aria || "热力图")}" style="max-width:${Math.max(lw + 4, 200) * 1.25}px">${s}</svg></figure>
  <div class="legend"><span>少</span>${steps.map((c) => `<i style="background:${c};width:18px;height:10px"></i>`).join("")}<span>多（${o.unit || "次"}：${fmtTick(lo)}–${fmtTick(hi)}）</span></div>`;
}

export { table };
