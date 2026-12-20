// 查看浮动奖命中的那几期：选的号、开奖号、当时的历史是否只到上一期；并按规则时期拆开前区命中率
import { loadData, runLab, summarize } from "./lab.mjs";
import * as C from "../../v2/app/core.js";
const data = loadData();
const ids = (process.argv[2] || "M02,M04,M14,M15,M01").split(",");
const r = runLab(data, { from: "2010-01-01", ids, keepPicks: true });
for (const [k, a] of Object.entries(r.acc)) {
  const s = summarize(a, Number(k.split("_")[1]));
  if (s.floatingHits.length) {
    for (const h of s.floatingHits) {
      const i = r.issues.indexOf(h.issue), row = r.picks[k][i], t = data.D.findIndex((d) => d[0] === h.issue);
      console.log(k, "浮动奖", h, "选号", row, "开奖", data.D[t].slice(2).join(" "), "上一期", data.D[t - 1][0], data.D[t - 1].slice(2).join(" "));
    }
  }
  const eras = Object.entries(s.eras).map(([e, x]) => `${e}: 前区均 ${x.meanF.toFixed(4)}（${x.n} 期）`).join("；");
  console.log(k.padEnd(6), eras);
}
// 2013-08-26 前后分开看前区命中（旧版分析的转折点）
for (const id of ids) for (const nb of [3]) {
  const k = `${id}_${nb}`, rows = r.picks[k];
  let a = [0, 0], b = [0, 0];
  r.issues.forEach((iss, i) => { const fh = Number(rows[i].split("|")[1][0]); const t = data.D.findIndex((d) => d[0] === iss); if (data.D[t][1] < "2013-08-26") { a[0] += fh; a[1]++; } else { b[0] += fh; b[1]++; } });
  const z = (m, n) => ((m / n - C.H0.front.mean) / Math.sqrt(C.H0.front.var / n));
  console.log(k, "2013-08-26 前", (a[0] / a[1]).toFixed(4), "z", z(a[0], a[1]).toFixed(2), a[1], "期 | 之后", (b[0] / b[1]).toFixed(4), "z", z(b[0], b[1]).toFixed(2), b[1], "期");
}
