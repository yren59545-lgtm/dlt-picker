// 冒烟测试：跑一遍回测，看速度和几个数字是否合理（撞号模型还没有时，少撞号类策略退化为不筛选）
import { loadData, runLab, summarize } from "./lab.mjs";
const t0 = Date.now();
const data = loadData();
console.log("期数", data.D.length, "撞号模型年份", Object.keys(data.crowdWF));
const r = runLab(data, { from: process.argv[2] || "2010-01-01", ids: (process.argv[3] || "M01,M02,M04,M10,M14,M15").split(",") });
console.log("回测期", r.issues[0], "→", r.issues[r.issues.length - 1], "共", r.issues.length, "期，用时", ((Date.now() - t0) / 1000).toFixed(1), "秒");
for (const [k, a] of Object.entries(r.acc)) {
  const s = summarize(a, Number(k.split("_")[1]));
  console.log(k.padEnd(7), "前区均", s.meanF.toFixed(4), "(理论", s.h0MeanF.toFixed(4), "p", s.pF.toFixed(3), ") 后区均", s.meanB.toFixed(4), "返奖率", (s.ret * 100).toFixed(1) + "%",
    "固定奖", (s.retFixed * 100).toFixed(1) + "% 期望", (s.retFixedExp * 100).toFixed(1) + "% p", s.pFixed.toFixed(3), "浮动命中", s.floatingHits.length, "未知", s.floatingUnknown, "最长不中", s.longestLosing);
}
console.log("泄漏审计", r.leakAudit.length, "条");
