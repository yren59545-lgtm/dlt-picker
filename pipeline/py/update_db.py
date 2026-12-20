"""每小时由 GitHub Actions 运行：增量更新 V2 数据库（v2/data）。不依赖本机，不需要任何密钥。

1. 抓 500 彩票网最近 30 期页（robots 允许）。抓不到：记一笔，正常退出，什么都不改。
2. 数据库里已有、页面上也有的期，号码和日期必须一致；不一致 → 停下、报警，不改数据。
3. 页面上比数据库新的期：期号连续、周一三六、日期不晚于今天（北京时间）。
   再抓网易彩票单期页和乐彩网单期页核对：号码+日期至少两个来源一致、没有来源不一致才收进库；
   只有 500 一个来源时先不收，下个小时再试；开奖已过一天还是只有一个来源，才按"单源"收进并标出来。
4. 奖级：网易和乐彩网一致 → 已核对；只有一个 → 单源；都还没公布 → 待公布（结算会等它）。
5. 顺便复查最近 10 期里奖级"单源 / 待公布 / 待确认"的（每次最多 6 个请求）。
6. 质量检查（期号连续、不重复、号码合法、星期、日期顺序、规则核对）写进 quality.json。
有变化才写文件；GITHUB_OUTPUT 写 changed=true/false。
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import pathlib
import sys
import time

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import build_db  # noqa: E402
import rules  # noqa: E402
import sources  # noqa: E402

DATA = pathlib.Path(os.environ["DLT_DATA_DIR"]) if os.environ.get("DLT_DATA_DIR") else ROOT / "v2" / "data"  # 测试时指向数据副本
FULL = DATA / "draws_full.json"
RUNLOG = DATA / "runs.jsonl"
SRC_NAMES = build_db.SRC_NAMES


def expected_next(prev_issue: str, date: dt.date) -> str:
    yy = "%02d" % (date.year % 100)
    return ("%05d" % (int(prev_issue) + 1)) if yy == prev_issue[:2] else yy + "001"


def valid_nums(f, b):
    return (isinstance(f, list) and isinstance(b, list) and len(f) == 5 and len(b) == 2 and f == sorted(set(f)) and b == sorted(set(b))
            and 1 <= f[0] and f[-1] <= 35 and 1 <= b[0] and b[-1] <= 12)


def get163(issue, log):
    try:
        text, meta = sources.fetch(sources.URL_163.format(issue=issue), sources.UA_163, timeout=30, retries=1, pause=3)
        r = sources.parse_163(text, issue)
        log.append({"src": "163", "issue": issue, "ok": bool(r)})
        return r
    except sources.FetchError as e:
        log.append({"src": "163", "issue": issue, "ok": False, "error": str(e)[:120]})
        return None


def get17500(issue, log):
    try:
        text, meta = sources.fetch(sources.URL_17500_DETAIL.format(issue=issue), sources.UA_BROWSER, timeout=30, retries=1, pause=3)
        r = sources.parse_17500_detail(text, issue)
        log.append({"src": "17500", "issue": issue, "ok": bool(r)})
        return r
    except sources.FetchError as e:
        log.append({"src": "17500", "issue": issue, "ok": False, "error": str(e)[:120]})
        return None


def make_record(issue, r500, n163, d17, prev_pool, now, notes, conflicts):
    """把三个来源合成一条记录（号码已确认一致）。"""
    era = rules.era_of(issue)
    ntier = len(era["tiers"])
    def published(src):
        # 奖级还没公布时页面上全是 0：最低奖级每期都有几百万注，它的注数为 0 就当还没公布
        if not src or not src.get("base"):
            return None
        b = src["base"][:ntier]
        return b if all(x is not None for x in b) and b[-1][0] else None
    base17, base63 = published(d17), published(n163)
    t500 = [r500.get("t1"), r500.get("t2")] if r500 else None
    if base17 or base63:
        primary = base17 or base63
        other = base63 if base17 else None
        tiers, tsrc, tst = build_db.pick_tiers(era, issue, prev_pool, primary, other, t500, notes, conflicts)
        if not base17:
            tsrc = ["163" if s == "17500" else s for s in tsrc]
        if tst == "一致" and len(set(tsrc)) == 1:
            tst = "单源"
    else:
        tiers, tsrc, tst = None, [], "待公布"
    pool, pool_src, pool_st = build_db.money_pick("奖池", (d17 or {}).get("pool") or (r500 or {}).get("pool"), (r500 or {}).get("pool") if d17 else None, (n163 or {}).get("pool_yi"), notes)
    sales, sales_src, sales_st = build_db.money_pick("销售额", (d17 or {}).get("sales") or (r500 or {}).get("sales"), (r500 or {}).get("sales") if d17 else None, (n163 or {}).get("sales_yi"), notes)
    addon = [None, None, None]
    for src in (d17, n163):
        if src and src.get("addon"):
            for k in range(3):
                if addon[k] is None and src["addon"][k]:
                    addon[k] = list(src["addon"][k])
    order = (d17 or {}).get("order") or (n163 or {}).get("order")
    ballset = (d17 or {}).get("ballset")  # 只用乐彩网单期页写明的套数；500 彩票网那一列没有标题，不用
    level = None
    if era["id"] == "E2026":
        level = "高档" if (prev_pool is not None and prev_pool >= era["pool_threshold"]) else "常规"
    if tiers:
        for k, t in enumerate(era["tiers"]):
            want = rules.fixed_amount(era, t, issue, prev_pool)
            if want is not None and tiers[k][0] and tiers[k][1] != want:
                notes.append("%s单注奖金 %s 元与规则 %s 元不符（可能规则变了，待确认）" % (t["name"], tiers[k][1], want))
                tst = "待确认"
    return tiers, tsrc, tst, pool, pool_src, pool_st, sales, sales_src, sales_st, addon, order, ballset, level, era["id"]


def quality(draws):
    probs, gaps = [], []
    seen = set()
    for i, d in enumerate(draws):
        if d["issue"] in seen:
            probs.append({"type": "重复期号", "issue": d["issue"]})
        seen.add(d["issue"])
        if not valid_nums(d["f"], d["b"]):
            probs.append({"type": "号码不合法", "issue": d["issue"]})
        day = dt.date.fromisoformat(d["date"])
        if day.weekday() not in (0, 2, 5):
            probs.append({"type": "不是周一三六", "issue": d["issue"], "date": d["date"]})
        if i:
            p = draws[i - 1]
            pday = dt.date.fromisoformat(p["date"])
            if d["issue"] != expected_next(p["issue"], day):
                probs.append({"type": "期号不连续", "from": p["issue"], "to": d["issue"]})
            if day <= pday:
                probs.append({"type": "日期没有递增", "from": p["issue"], "to": d["issue"]})
            if (day - pday).days > 3:
                m = pday.month
                hint = "春节前后" if m in (1, 2) else ("国庆前后" if m in (9, 10) else ("2020 年疫情停售" if d["issue"].startswith("20") and (day - pday).days > 30 else "其他"))
                gaps.append({"from": p["issue"], "from_date": p["date"], "to": d["issue"], "to_date": d["date"], "days": (day - pday).days, "when": hint})
    from collections import Counter
    st = Counter(d["check"]["status"] for d in draws)
    eras = {}
    for d in draws:
        e = eras.setdefault(d["era"], {"first": d["issue"], "last": d["issue"], "n": 0})
        e["last"] = d["issue"]; e["n"] += 1
    pending = [{"issue": d["issue"], "notes": [x for x in d["notes"] if "待确认" in x or "待公布" in x][:3]} for d in draws if d["check"]["status"] == "待确认" or d["check"].get("tiers") == "待公布"]
    by_year = Counter(d["issue"][:2] for d in draws)
    return {
        "count": len(draws), "first": draws[0]["issue"], "last": draws[-1]["issue"], "problems": probs, "long_gaps": gaps,
        "status_counts": dict(st), "eras": eras, "pending": pending, "issues_per_year": {"20" + k: v for k, v in sorted(by_year.items())},
        "checks": ["期号连续（每年从 001 起）", "期号不重复", "号码合法（前区 5 个 1–35 不重复，后区 2 个 1–12 不重复）", "开奖日是周一、三、六", "日期递增",
                   "固定奖单注奖金与当时规则一致", "各来源号码、奖级、奖池、销售额逐项核对"],
        "unavailable": ["逐期开奖时间：没有公开来源，只能写常规时间 21:25", "2007–2019 年的低奖级：只有乐彩网一个来源（网易 2020 年起才有单期页）",
                        "固定奖级的追加注数：来源没有提供", "摇奖用球第几套：只有乐彩网/500 彩票网近期页面提供"],
    }


def write_all(full, draws, now):
    canon = "\n".join("%s %s %s+%s" % (d["issue"], d["date"], ",".join(map(str, d["f"])), ",".join(map(str, d["b"]))) for d in draws)
    fp = hashlib.sha256(canon.encode("utf-8")).hexdigest()
    full.update({"generated_at": now, "count": len(draws), "first": draws[0]["issue"], "last": draws[-1]["issue"], "fingerprint": fp, "draws": draws})
    tmp = FULL.with_name("draws_full.json.tmp")
    tmp.write_text(json.dumps(full, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, FULL)
    mini = {"schema": 1, "generated_at": now, "fingerprint": fp, "count": len(draws), "draws": [[d["issue"], d["date"]] + d["f"] + d["b"] for d in draws]}
    (DATA / "draws.json").write_text(json.dumps(mini, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    build_db.write_csv(draws)
    write_prizes(draws, now)
    return fp


def write_prizes(draws, now):
    """浏览器核对奖金用的精简表：期号 → [规则时期, 上期奖池是否 ≥8 亿, 各奖级 [注数, 单注奖金], 一二等奖追加]"""
    out, prev = {}, None
    for d in draws:
        out[d["issue"]] = [d["era"], 1 if (prev is not None and prev >= 800_000_000) else 0, d["tiers"], d["addon"][:2] if d["addon"] else None, d["check"]["tiers"]]
        prev = d["pool"]
    (DATA / "prizes.json").write_text(json.dumps({"generated_at": now, "prizes": out}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def finish(changed, summary):
    summary["changed"] = changed
    print("RESULT_JSON: " + json.dumps(summary, ensure_ascii=False))
    if changed:
        with open(RUNLOG, "a", encoding="utf-8") as f:
            f.write(json.dumps(summary, ensure_ascii=False) + "\n")
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            print("changed=" + ("true" if changed else "false"), file=f)
    sys.exit(0)


def main():
    now = sources.iso_now()
    today = sources.now_cn().date()
    full = json.loads(FULL.read_text(encoding="utf-8"))
    draws = full["draws"]
    log, conflicts = [], []
    summary = {"time": now, "step": "update_db", "last_before": draws[-1]["issue"]}
    try:
        text, meta = sources.fetch(sources.URL_500_RECENT, sources.UA_BROWSER, encoding="gbk")
        R = {r["issue"]: r for r in sources.parse_500_recent(text)}
        if len(R) < 20:
            raise sources.FetchError("最近 30 期页只解析出 %d 期" % len(R))
        summary["src500"] = {"ok": True, "rows": len(R)}
    except sources.FetchError as e:
        summary["src500"] = {"ok": False, "error": str(e)[:200]}
        late = (today - dt.date.fromisoformat(draws[-1]["date"])).days > 4
        summary["alert"] = "500 彩票网抓取失败" + ("，且最新一期已超过 4 天" if late else "")
        finish(False, summary)
    M = {d["issue"]: d for d in draws}
    for iss, r in R.items():
        if iss in M and (r["date"], r["front"], r["back"]) != (M[iss]["date"], M[iss]["f"], M[iss]["b"]):
            summary["alert"] = "已有数据与 500 彩票网不一致：%s 期" % iss
            finish(False, summary)
    changed = False
    new = sorted((r for k, r in R.items() if k > draws[-1]["issue"]), key=lambda r: r["issue"])
    if len(new) > 15:
        summary["alert"] = "一次多出 %d 期，不正常，没有收进" % len(new)
        finish(False, summary)
    added = []
    for r in new:
        prev = draws[-1]
        day = dt.date.fromisoformat(r["date"])
        if not (valid_nums(r["front"], r["back"]) and dt.date.fromisoformat(prev["date"]) < day <= today and day.weekday() in (0, 2, 5) and r["issue"] == expected_next(prev["issue"], day)):
            summary["alert"] = "新开奖没通过检查：%s %s，上一期 %s %s" % (r["issue"], r["date"], prev["issue"], prev["date"])
            break
        n163 = get163(r["issue"], log)
        time.sleep(1.0)
        d17 = get17500(r["issue"], log)
        agree, disagree = ["500"], []
        for key, src in (("163", n163), ("17500", d17)):
            if not src or not src.get("front"):
                continue
            if (src.get("date"), src.get("front"), src.get("back")) == (r["date"], r["front"], r["back"]):
                agree.append(key)
            else:
                disagree.append({key: [src.get("date"), src.get("front"), src.get("back")]})
        if disagree:
            summary["alert"] = "%s 期各来源号码不一致：500 %s，%s" % (r["issue"], [r["date"], r["front"], r["back"]], disagree)
            break
        if len(agree) < 2 and (today - day).days < 1:
            summary.setdefault("waiting", []).append({"issue": r["issue"], "why": "只有 500 彩票网一个来源，等网易/乐彩网更新"})
            break
        notes = []
        tiers, tsrc, tst, pool, pool_src, pool_st, sales, sales_src, sales_st, addon, order, ballset, level, era = make_record(r["issue"], r, n163, d17, prev["pool"], now, notes, conflicts)
        num_status = {3: "三源一致", 2: "两源一致"}.get(len(agree), "单源")
        sts = [num_status, pool_st, sales_st, tst]
        status = "待确认" if "待确认" in sts else ("待公布" if tst == "待公布" else ("已裁决" if "已裁决" in sts else ("单源" if "单源" in (num_status, tst) else "已核对")))
        if tiers is None:
            era_def = rules.era_of(r["issue"])
            tiers = [[None, None] for _ in era_def["tiers"]]
        rec = {"issue": r["issue"], "date": r["date"], "time": None, "f": r["front"], "b": r["back"], "order": order, "ballset": ballset,
               "sales": sales, "pool": pool, "era": era, "level": level, "tiers": tiers, "addon": addon,
               "src": {"numbers": [SRC_NAMES[s] for s in agree], "tiers": [SRC_NAMES[s] for s in dict.fromkeys(tsrc)], "pool": [SRC_NAMES[s] for s in dict.fromkeys(pool_src)], "sales": [SRC_NAMES[s] for s in dict.fromkeys(sales_src)]},
               "check": {"status": status, "numbers": num_status, "pool": pool_st, "sales": sales_st, "tiers": tst},
               "notes": notes, "fetched_at": now, "updated_at": now}
        draws.append(rec)
        added.append(r["issue"])
        changed = True
    # ---- 复查最近 10 期没核对完的奖级 ----
    budget = 6
    for i in range(max(1, len(draws) - 10), len(draws)):
        d = draws[i]
        if d["issue"] in added or budget <= 0:
            continue
        if d["check"].get("tiers") not in ("单源", "待公布") and d["check"]["status"] != "待确认":
            continue
        n163 = get163(d["issue"], log); budget -= 1
        time.sleep(1.0)
        d17 = get17500(d["issue"], log); budget -= 1
        r500 = R.get(d["issue"])
        notes = [x for x in d["notes"] if "待公布" not in x]
        tiers, tsrc, tst, pool, pool_src, pool_st, sales, sales_src, sales_st, addon, order, ballset, level, era = make_record(d["issue"], r500, n163, d17, draws[i - 1]["pool"], now, notes, conflicts)
        if tiers is None:
            continue
        if tst != d["check"].get("tiers") or tiers != d["tiers"]:
            d.update({"tiers": tiers, "addon": addon, "order": d["order"] or order, "ballset": d["ballset"] or ballset, "pool": pool, "sales": sales, "level": level, "notes": notes, "updated_at": now})
            d["src"]["tiers"] = [SRC_NAMES[s] for s in dict.fromkeys(tsrc)]
            d["check"]["tiers"] = tst
            sts = [d["check"]["numbers"], pool_st, sales_st, tst]
            d["check"]["status"] = "待确认" if "待确认" in sts else ("已裁决" if "已裁决" in sts else ("单源" if "单源" in (d["check"]["numbers"], tst) else "已核对"))
            summary.setdefault("rechecked", []).append({"issue": d["issue"], "tiers": tst})
            changed = True
    summary["added"] = added
    summary["fetches"] = log
    summary["last_after"] = draws[-1]["issue"]
    # 质量报告：内容变了才写（时间戳不算）
    q = quality(draws)
    qpath = DATA / "quality.json"
    old = json.loads(qpath.read_text(encoding="utf-8")) if qpath.exists() else {}
    if {k: v for k, v in old.items() if k != "generated_at"} != q:
        q2 = dict(q, generated_at=now)
        qpath.write_text(json.dumps(q2, ensure_ascii=False, indent=1), encoding="utf-8")
        changed = True
    if changed:
        summary["fingerprint"] = write_all(full, draws, now)
    finish(changed, summary)


if __name__ == "__main__":
    main()
