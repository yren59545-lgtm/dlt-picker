// 我的记录：只存在这台设备的浏览器里（localStorage），不上传到任何地方。可以导出成文件备份、再导入恢复。
import { C, store, S } from "./app.js";

export const loadRecords = () => (store.get("records", []) || []).filter((r) => r && r.f && r.b);
export const saveRecords = (rs) => store.set("records", rs);
export const betsOf = (r) => C.comb(r.f.length, 5) * C.comb(r.b.length, 2);
export const costOf = (r) => betsOf(r) * (2 + (r.addon ? 1 : 0)) * (r.multi || 1);
export function newRecord(o) {
  const r = { id: "r" + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36), issue: o.issue, f: o.f.slice().sort((a, b) => a - b), b: o.b.slice().sort((a, b) => a - b),
    multi: o.multi || 1, addon: !!o.addon, bought: o.bought !== false, date: o.date || new Date(Date.now() + C.BJ).toISOString().slice(0, 10), note: o.note || "", src: o.src || "手动录入", created: new Date().toISOString() };
  r.cost = o.cost != null ? o.cost : costOf(r);
  return r;
}
export function validRecordPick(f, b) {
  return f.length >= 5 && f.length <= 20 && b.length >= 2 && b.length <= 12 && new Set(f).size === f.length && new Set(b).size === b.length && f.every((n) => n >= 1 && n <= 35) && b.every((n) => n >= 1 && n <= 12);
}
// 追加：2019 年起只有一、二等奖能追加（按当期公布的追加单注奖金算）；更早时期的追加规则还没逐条核实，没有公布金额的奖级不计
const addonTiers = (era, k) => (era.id === "E2019" || era.id === "E2026" ? k <= 1 : true);
// 结算任意复式（前区 n 个、后区 m 个）：按命中个数组合数直接算各奖级注数
export function settleRecord(r, rec, prevPool) {
  const era = C.eraOf(S.eras, rec.issue);
  const h = r.f.filter((x) => rec.f.includes(x)).length, g = r.b.filter((x) => rec.b.includes(x)).length, nf = r.f.length, nbk = r.b.length;
  const tiers = {}, mult = r.multi || 1;
  let prize = 0, addonPrize = 0, unknown = 0, addonUnknown = false;
  for (let k = 0; k <= Math.min(5, h); k++) {
    const cf = C.comb(h, k) * C.comb(nf - h, 5 - k);
    if (!cf) continue;
    for (let j = 0; j <= Math.min(2, g); j++) {
      const cb = C.comb(g, j) * C.comb(nbk - g, 2 - j);
      if (!cb) continue;
      const cnt = cf * cb, p = C.betPrize(era, rec, prevPool, k, j);
      if (p.k < 0) continue;
      const name = era.tiers[p.k].name;
      tiers[name] = (tiers[name] || 0) + cnt * mult;
      if (p.known) prize += p.amount * cnt * mult; else unknown += cnt * mult;
      if (r.addon && addonTiers(era, p.k)) {
        const a = rec.addon && rec.addon[p.k];
        if (a && a[0] > 0 && a[1] > 0) addonPrize += a[1] * cnt * mult; else addonUnknown = true;
      }
    }
  }
  return { h, g, hitF: r.f.filter((x) => rec.f.includes(x)), hitB: r.b.filter((x) => rec.b.includes(x)), tiers, prize: prize + addonPrize, base: prize, addonPrize, unknown, addonUnknown, era: era.id };
}
