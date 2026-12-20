"""一次性建库：用乐彩网全历史文件做主源，和其他来源逐期核对，写出 v2/data 下的数据库文件。

    python pipeline/py/build_db.py [--csv500 <11 月的 500 全表 CSV>] [--fetch]

--fetch：重新下载乐彩网全历史文件和 500 彩票网最近 30 期（否则用 pipeline/cache 里最新的，且不用最近 30 期页）。
网易单期数据读 pipeline/data/src163.jsonl（由 backfill_163.py 生成）。

裁决规则（每期每个字段，结果和理由写进该期的 notes）：
  · 号码、日期：所有来源必须一致，否则该期标"待确认"（目前 0 期）。
  · 奖池、销售额：乐彩网与 500 彩票网比；差 1 元以内算一致；乐彩网取整到万元的用 500 的精确值；
    真不一致时看网易（网易把金额截断到 0.01 亿元）站在哪边；判断不了就标"待确认"、暂用乐彩网。
  · 各奖级：三个来源（乐彩网、网易、500 彩票网只有一二等奖）少数服从多数；只有两源且不一致时：
    乐彩网的值等于网易相邻奖级的值 → 乐彩网该期错位，用网易；有一边单注奖金不合规则 → 用合规则的；否则"待确认"。
"""
from __future__ import annotations

import csv
import datetime as dt
import hashlib
import json
import pathlib
import sys
from collections import Counter

sys.stdout.reconfigure(encoding="utf-8")
HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import rules  # noqa: E402
import sources  # noqa: E402

DATA = ROOT / "v2" / "data"
CACHE = ROOT / "pipeline" / "cache"
SRC_NAMES = {"17500": "乐彩网", "500": "500彩票网", "163": "网易彩票"}


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def load_17500(fetch: bool):
    if fetch:
        text, meta = sources.fetch(sources.URL_17500_FULL, sources.UA_BROWSER)
        CACHE.mkdir(parents=True, exist_ok=True)
        (CACHE / ("dlt_asc_%s.txt" % sources.now_cn().strftime("%Y%m%d"))).write_text(text, encoding="utf-8")
    else:
        p = sorted(CACHE.glob("dlt_asc_*.txt"))[-1]
        text = p.read_text(encoding="utf-8")
        meta = {"url": sources.URL_17500_FULL, "bytes": len(text.encode("utf-8")), "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
                "fetched_at": dt.datetime.fromtimestamp(p.stat().st_mtime, sources.CN).isoformat(timespec="seconds"), "cached_file": p.name}
    return sources.parse_17500_full(text), meta


def load_500_csv(path):
    if not path:
        return {}
    n = lambda s: None if s.strip() in ("", "-") else int(s.replace(",", ""))  # noqa: E731
    out = {}
    for r in csv.DictReader(open(path, encoding="utf-8-sig")):
        out[r["issue"]] = {"date": r["date"], "front": [int(r["f%d" % k]) for k in range(1, 6)], "back": [int(r["b1"]), int(r["b2"])],
                           "pool": n(r["extra1"]), "t1": [n(r["extra2"]), n(r["extra3"])], "t2": [n(r["extra4"]), n(r["extra5"])], "sales": n(r["extra6"])}
    return out


def load_500_recent(fetch: bool):
    if not fetch:
        return {}, None
    text, meta = sources.fetch(sources.URL_500_RECENT, sources.UA_BROWSER, encoding="gbk")
    rows = sources.parse_500_recent(text)
    return {r["issue"]: r for r in rows}, dict(meta, rows=len(rows))


def load_163():
    p = ROOT / "pipeline" / "data" / "src163.jsonl"
    out = {}
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line)
                if r.get("ok") and r.get("parser") == 2:
                    out[r["issue"]] = r  # 后写的覆盖先写的
    return out


def near163(v, yi):
    """网易把金额截断（个别四舍五入）到 0.01 亿元。"""
    if v is None or yi is None:
        return None
    lo = round(yi * 100) * 1_000_000
    return lo - 500_000 <= v < lo + 1_000_000


def money_pick(field, base, other, yi, notes):
    """base=乐彩网，other=500 彩票网，yi=网易（亿元）。返回 (采用值, 一致的来源, 状态)。"""
    if base is None and other is None:
        return None, [], "缺失"
    if base is None:
        return other, ["500"], "单源"
    srcs = ["17500"]
    if other is None or abs(other - base) <= 1:
        if other is not None:
            srcs.append("500")
        ok = near163(base, yi)
        if ok:
            srcs.append("163")
        elif ok is False:
            notes.append("%s：网易为 %.2f 亿元，与 %s 对不上（待确认）" % (field, yi, f"{base:,}"))
            return base, srcs, "待确认"
        return base, srcs, "一致" if len(srcs) > 1 else "单源"
    if base % 10000 == 0 and abs(other - base) < 10000:
        notes.append("%s：乐彩网取整到万元（%s），采用 500 彩票网的 %s" % (field, f"{base:,}", f"{other:,}"))
        return other, ["500", "17500"] + (["163"] if near163(other, yi) else []), "已裁决"
    nb, no = near163(base, yi), near163(other, yi)
    if nb and not no:
        notes.append("%s：500 彩票网为 %s，乐彩网 %s 与网易一致，采用乐彩网" % (field, f"{other:,}", f"{base:,}"))
        return base, ["17500", "163"], "已裁决"
    if no and not nb:
        notes.append("%s：乐彩网为 %s，500 彩票网 %s 与网易一致，采用 500 彩票网" % (field, f"{base:,}", f"{other:,}"))
        return other, ["500", "163"], "已裁决"
    notes.append("%s：500 彩票网为 %s，乐彩网为 %s，无法确认，暂用乐彩网（待确认）" % (field, f"{other:,}", f"{base:,}"))
    return base, ["17500"], "待确认"


def pick_tiers(era, iss, prev_pool, t17, t63, t500, notes, conflicts):
    ntier = len(era["tiers"])
    out, status = [], "一致"
    agree = {"17500": True, "163": t63 is not None, "500": t500 is not None}
    for k in range(ntier):
        name = era["tiers"][k]["name"]
        c17 = list(t17[k])
        c63 = list(t63[k]) if t63 and t63[k] else None
        c5 = list(t500[k]) if t500 and k < 2 and t500[k] and t500[k][0] is not None else None
        cands = {"17500": c17}
        if c63:
            cands["163"] = c63
        if c5:
            cands["500"] = c5
        vals = list(cands.values())
        best = max(vals, key=lambda v: sum(1 for w in vals if w == v))
        nagree = sum(1 for w in vals if w == best)
        chosen = None
        if nagree == len(vals):
            chosen = best
        elif nagree >= 2:
            losers = [s for s, v in cands.items() if v != best]
            notes.append("%s：%s为 %s，其余来源为 %s，采用多数" % (name, "、".join(SRC_NAMES[s] for s in losers), cands[losers[0]], best))
            chosen, status = best, "已裁决" if status == "一致" else status
        elif c63:
            shifted = (k > 0 and t63[k - 1] and c17 == list(t63[k - 1])) or (k + 1 < ntier and t63[k + 1] and c17 == list(t63[k + 1]))
            want = rules.fixed_amount(era, era["tiers"][k], iss, prev_pool)
            if shifted:
                notes.append("%s：乐彩网 %s 等于网易相邻奖级的值（乐彩网该期奖级错位），采用网易 %s" % (name, c17, c63))
                chosen = c63
            elif want is not None and c63[1] == want and c17[1] != want:
                notes.append("%s：乐彩网单注奖金 %s 元不合规则（%s 元），采用网易 %s" % (name, c17[1], want, c63))
                chosen = c63
            elif want is not None and c17[1] == want and c63[1] != want:
                notes.append("%s：网易单注奖金 %s 元不合规则（%s 元），采用乐彩网 %s" % (name, c63[1], want, c17))
                chosen = c17
            if chosen is not None:
                status = "已裁决" if status == "一致" else status
            else:
                notes.append("%s：网易为 %s，乐彩网为 %s，无法确认，暂用乐彩网（待确认）" % (name, c63, c17))
                conflicts.append({"issue": iss, "field": name, "17500": c17, "163": c63})
                chosen, status = c17, "待确认"
        else:
            notes.append("%s：500 彩票网为 %s，乐彩网为 %s，无法确认，暂用乐彩网（待确认）" % (name, c5, c17))
            conflicts.append({"issue": iss, "field": name, "17500": c17, "500": c5})
            chosen, status = c17, "待确认"
        out.append(chosen)
        for s, v in cands.items():
            if v != chosen:
                agree[s] = False
    srcs = [s for s, ok in agree.items() if ok]
    if status == "一致" and len(srcs) == 1:
        status = "单源"
    return out, srcs, status


def main():
    fetch = "--fetch" in sys.argv
    L, meta17500 = load_17500(fetch)
    P = load_500_csv(arg("--csv500"))
    R, meta500r = load_500_recent(fetch)
    N = load_163()
    now = sources.iso_now()
    out, conflicts, prev_pool = [], [], None
    for r in L:
        iss, notes = r["issue"], []
        era = rules.era_of(iss)
        p500, r500, n163 = P.get(iss) or {}, R.get(iss) or {}, N.get(iss)
        q500 = p500 or r500
        # ---- 号码、日期 ----
        num_src, num_bad, date_only = ["17500"], False, []
        for key, src in (("500", p500), ("500", r500), ("163", n163)):
            if not src:
                continue
            if (src.get("date"), src.get("front"), src.get("back")) == (r["date"], r["front"], r["back"]):
                num_src.append(key)
            elif (src.get("front"), src.get("back")) == (r["front"], r["back"]):
                date_only.append((key, src.get("date")))  # 号码一样，只有日期不同
            else:
                num_bad = True
                conflicts.append({"issue": iss, "field": "号码/日期", "17500": [r["date"], r["front"], r["back"]], key: [src.get("date"), src.get("front"), src.get("back")]})
                notes.append("号码与%s不一致（待确认）" % SRC_NAMES[key])
        nsrc = sorted(set(num_src))
        num_status = "待确认" if num_bad else {3: "三源一致", 2: "两源一致"}.get(len(nsrc), "单源")
        if date_only and not num_bad:
            other = "、".join("%s为 %s" % (SRC_NAMES[k], v) for k, v in date_only)
            if len(nsrc) >= 2:
                # 乐彩网和 500 彩票网日期一致、号码三源一致：日期按多数。
                # 见过的两例（22113、24115）网易写的都是国庆休市前原定的开奖日，另外两家是休市后实际开奖的日子。
                notes.append("开奖日期：%s，乐彩网和 500 彩票网都是 %s，采用多数（号码三家一致）" % (other, r["date"]))
                num_status = "已裁决"
            else:
                notes.append("开奖日期：%s，乐彩网为 %s，无法确认（待确认）" % (other, r["date"]))
                conflicts.append({"issue": iss, "field": "日期", "17500": r["date"], "other": date_only})
                num_status = "待确认"
        # ---- 奖池、销售额 ----
        pool, pool_src, pool_st = money_pick("奖池", r["pool"], q500.get("pool") if q500 else None, n163.get("pool_yi") if n163 else None, notes)
        sales, sales_src, sales_st = money_pick("销售额", r["sales"], q500.get("sales") if q500 else None, n163.get("sales_yi") if n163 else None, notes)
        # ---- 奖级 ----
        t63 = n163["base"] if n163 and n163.get("base") else None
        t500 = [q500.get("t1"), q500.get("t2")] if q500 else None
        tiers, tier_src, tier_st = pick_tiers(era, iss, prev_pool, r["base"], t63, t500, notes, conflicts)
        if n163 and n163.get("rows_ok") is False:
            notes.append("网易该期页面里有一行 注数×单注奖金 ≠ 合计")
        # ---- 追加（一至三等奖）----
        addon = [list(x) if (x[0] or x[1]) else None for x in r["addon"]]
        if n163:
            na = n163.get("addon") or [None, None, None]
            for k in range(3):
                a17, a63 = addon[k], (list(na[k]) if na[k] else None)
                if a17 == a63:
                    continue
                if a17 is None:
                    addon[k] = a63
                    notes.append("%s追加：乐彩网缺，用网易 %s" % (sources.TIER_NAMES[k], a63))
                elif a63 is None and k == 2 and era["id"] in ("E2019", "E2026"):
                    notes.append("三等奖追加：乐彩网记有 %s，但这一时期规则没有三等奖追加、网易也没有，已去掉" % (a17,))
                    addon[k] = None
                elif a63 is not None:
                    notes.append("%s追加：网易为 %s，乐彩网为 %s，暂用乐彩网（待确认）" % (sources.TIER_NAMES[k], a63, a17))
                    tier_st = "待确认"
        # ---- 固定奖金额和规则核对（裁决后仍不合的标出来）----
        for k, t in enumerate(era["tiers"]):
            want = rules.fixed_amount(era, t, iss, prev_pool)
            if want is not None and tiers[k][0] and tiers[k][1] != want:
                notes.append("%s单注奖金 %s 元与规则 %s 元不符（待确认）" % (t["name"], tiers[k][1], want))
                tier_st = "待确认"
        level = None
        if era["id"] == "E2026":
            level = "高档" if (prev_pool is not None and prev_pool >= era["pool_threshold"]) else "常规"
        order = r["order"]
        if n163 and n163.get("order"):
            if order and order != n163["order"]:
                notes.append("出球顺序：网易为 %s，乐彩网为 %s（待确认）" % (n163["order"], order))
            elif not order:
                order = n163["order"]
        sts = [num_status, pool_st, sales_st, tier_st]
        status = "待确认" if "待确认" in sts else ("已裁决" if "已裁决" in sts else ("单源" if "单源" in (num_status, tier_st) else "已核对"))
        out.append({
            "issue": iss, "date": r["date"], "time": None,
            "f": r["front"], "b": r["back"], "order": order, "ballset": None,  # 只收乐彩网单期页上写明的"本期使用第 N 套摇奖球"；500 彩票网历史页那一列没有标题，含义不确定，不用
            "sales": sales, "pool": pool, "era": era["id"], "level": level,
            "tiers": tiers, "addon": addon,
            "src": {"numbers": [SRC_NAMES[s] for s in nsrc], "tiers": [SRC_NAMES[s] for s in tier_src],
                    "pool": [SRC_NAMES[s] for s in dict.fromkeys(pool_src)], "sales": [SRC_NAMES[s] for s in dict.fromkeys(sales_src)]},
            "check": {"status": status, "numbers": num_status, "pool": pool_st, "sales": sales_st, "tiers": tier_st},
            "notes": notes, "fetched_at": meta17500["fetched_at"], "updated_at": now,
        })
        prev_pool = pool

    DATA.mkdir(parents=True, exist_ok=True)
    canon = "\n".join("%s %s %s+%s" % (d["issue"], d["date"], ",".join(map(str, d["f"])), ",".join(map(str, d["b"]))) for d in out)
    fp = hashlib.sha256(canon.encode("utf-8")).hexdigest()
    full = {"schema": 1, "generated_at": now, "count": len(out), "first": out[0]["issue"], "last": out[-1]["issue"], "fingerprint": fp,
            "fingerprint_note": "SHA-256（每期一行：期号 日期 前区+后区），只覆盖号码和日期",
            "sources": {"17500": meta17500, "500recent": meta500r, "500csv": {"note": "2026-11 抓取的 500 彩票网全表（本机文件，只用来核对）", "rows": len(P)},
                        "163": {"note": "网易彩票单期页（2020 年起才有）", "rows": len(N)}},
            "fields": {"issue": "期号", "date": "开奖日期", "time": "开奖时间（逐期时间没有公开来源，留空；常规时间见 rules.json）",
                       "f": "前区（升序）", "b": "后区（升序）", "order": "出球顺序（前 5 后 2；2014 年以后才有）", "ballset": "摇奖用球第几套（只有 500 彩票网最近 30 期提供）",
                       "sales": "本期销售额（元）", "pool": "本期开奖后奖池（元）", "era": "适用规则时期（见 rules.json）", "level": "2026 年版固定奖档位（上期奖池 ≥ 8 亿为高档）",
                       "tiers": "各奖级 [中奖注数, 单注奖金]（基本投注）", "addon": "一至三等奖追加 [注数, 单注奖金]；null = 没有或规则不适用",
                       "src": "各字段有哪些来源一致", "check": "校验状态：已核对 / 已裁决（来源不一致但能判断）/ 待确认（判断不了）/ 单源", "notes": "核对备注",
                       "fetched_at": "主源抓取时间", "updated_at": "本条最后更新时间"},
            "draws": out}
    (DATA / "draws_full.json").write_text(json.dumps(full, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    mini = {"schema": 1, "generated_at": now, "fingerprint": fp, "count": len(out), "draws": [[d["issue"], d["date"]] + d["f"] + d["b"] for d in out]}
    (DATA / "draws.json").write_text(json.dumps(mini, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    write_csv(out)
    (DATA / "rules.json").write_text(json.dumps({"schema": 1, "generated_at": now, "eras": rules.ERAS}, ensure_ascii=False, indent=1), encoding="utf-8")
    (ROOT / "pipeline" / "audit" / "out").mkdir(parents=True, exist_ok=True)
    (ROOT / "pipeline" / "audit" / "out" / "build_conflicts.json").write_text(json.dumps(conflicts, ensure_ascii=False, indent=1), encoding="utf-8")
    print("写出 %d 期，指纹 %s" % (len(out), fp[:16]))
    for key in ("status", "numbers", "pool", "sales", "tiers"):
        print("  %-8s" % key, dict(Counter(d["check"][key] for d in out)))
    pend = [d for d in out if d["check"]["status"] == "待确认"]
    print("待确认 %d 期：" % len(pend))
    for d in pend[:40]:
        print("   ", d["issue"], [x for x in d["notes"] if "待确认" in x][:2])


def write_csv(out):
    with open(DATA / "draws.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        head = ["期号", "开奖日期", "前区1", "前区2", "前区3", "前区4", "前区5", "后区1", "后区2", "出球顺序", "销售额(元)", "奖池(元)", "规则时期"]
        for k in range(9):
            head += ["%s注数" % sources.TIER_NAMES[k], "%s单注奖金" % sources.TIER_NAMES[k]]
        for k in range(3):
            head += ["%s追加注数" % sources.TIER_NAMES[k], "%s追加单注奖金" % sources.TIER_NAMES[k]]
        head += ["校验状态", "号码来源", "备注"]
        w.writerow(head)
        for d in out:
            row = [d["issue"], d["date"]] + d["f"] + d["b"] + [" ".join("%02d" % x for x in d["order"]) if d["order"] else "", d["sales"], d["pool"], d["era"]]
            for k in range(9):
                row += d["tiers"][k] if k < len(d["tiers"]) else ["", ""]
            for k in range(3):
                row += d["addon"][k] if d["addon"][k] else ["", ""]
            row += [d["check"]["status"], "、".join(d["src"]["numbers"]), "；".join(d["notes"])]
            w.writerow(row)


if __name__ == "__main__":
    main()
