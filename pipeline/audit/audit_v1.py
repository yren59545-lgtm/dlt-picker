"""P0 审计：v1 的历史数据质量，以及三个来源互相核对；再从奖级数据里找出规则变化点。

用法：python pipeline/audit/audit_v1.py <500 彩票网全表 CSV（11 月抓的）>
输出：pipeline/audit/out/audit_v1.json，并打印摘要。
"""
import csv
import datetime as dt
import json
import pathlib
import sys
from collections import Counter

sys.stdout.reconfigure(encoding="utf-8")
ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline" / "py"))
import sources  # noqa: E402

CACHE = ROOT / "pipeline" / "cache"
OUT = ROOT / "pipeline" / "audit" / "out"
CACHE.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)


def expected_next(prev_issue, date):
    yy = "%02d" % (date.year % 100)
    return ("%05d" % (int(prev_issue) + 1)) if yy == prev_issue[:2] else yy + "001"


def check_series(rows, label):
    """rows: [(issue, date_str, front[5], back[2])]，按期号排好。"""
    probs = []
    seen = Counter(r[0] for r in rows)
    for k, c in seen.items():
        if c > 1:
            probs.append(("重复期号", k, c))
    gaps = []
    for i, (iss, d, f, b) in enumerate(rows):
        day = dt.date.fromisoformat(d)
        if not (len(f) == 5 and len(set(f)) == 5 and all(1 <= x <= 35 for x in f) and f == sorted(f)):
            probs.append(("前区不合法", iss, f))
        if not (len(b) == 2 and len(set(b)) == 2 and all(1 <= x <= 12 for x in b) and b == sorted(b)):
            probs.append(("后区不合法", iss, b))
        if day.weekday() not in (0, 2, 5):
            probs.append(("不是周一三六", iss, d))
        if i:
            pi, pd = rows[i - 1][0], dt.date.fromisoformat(rows[i - 1][1])
            if iss != expected_next(pi, day):
                probs.append(("期号不连续", pi, iss))
            if day <= pd:
                probs.append(("日期没有递增", pi, iss))
            if (day - pd).days > 3:
                gaps.append([pi, rows[i - 1][1], iss, d, (day - pd).days])
    return {"label": label, "n": len(rows), "first": rows[0][:2], "last": rows[-1][:2], "problems": probs, "long_gaps": gaps}


def main():
    csv500 = sys.argv[1]
    res = {"generated_at": sources.iso_now()}

    # 1) 乐彩网全历史
    text, meta = sources.fetch(sources.URL_17500_FULL, sources.UA_BROWSER)
    (CACHE / ("dlt_asc_%s.txt" % sources.now_cn().strftime("%Y%m%d"))).write_text(text, encoding="utf-8")
    L = sources.parse_17500_full(text)
    res["src_17500"] = meta
    s17 = check_series([(r["issue"], r["date"], r["front"], r["back"]) for r in L], "乐彩网 dlt_asc.txt")

    # 2) v1 网站里的数据和撞号模型
    emb = json.loads((ROOT / "data" / "crowd_model_embed.json").read_text(encoding="utf-8"))
    V = [(d[0], d[1], d[2:7], d[7:9]) for d in emb["draws"]]
    sv1 = check_series(V, "v1 网站内置数据")
    res["v1_fit"] = emb["fit"]

    # 3) 500 彩票网全表（11 月按 newinc 接口抓的，磁盘上已有）
    P = {}
    for r in csv.DictReader(open(csv500, encoding="utf-8-sig")):
        n = lambda s: None if s.strip() in ("", "-") else int(s.replace(",", ""))  # noqa: E731
        P[r["issue"]] = {"date": r["date"], "front": [int(r["f%d" % k]) for k in range(1, 6)], "back": [int(r["b1"]), int(r["b2"])],
                         "pool": n(r["extra1"]), "t1": [n(r["extra2"]), n(r["extra3"])], "t2": [n(r["extra4"]), n(r["extra5"])], "sales": n(r["extra6"])}

    # 4) 500 彩票网最近 30 期（robots 允许的页面）
    rtext, rmeta = sources.fetch(sources.URL_500_RECENT, sources.UA_BROWSER, encoding="gbk")
    R = {r["issue"]: r for r in sources.parse_500_recent(rtext)}
    res["src_500_recent"] = dict(rmeta, rows=len(R))

    Lm = {r["issue"]: r for r in L}
    cmp_v1, cmp_500, cmp_recent = [], [], []
    for iss, d, f, b in V:
        x = Lm.get(iss)
        if x is None:
            cmp_v1.append(("乐彩网没有", iss))
        elif (x["date"], x["front"], x["back"]) != (d, f, b):
            cmp_v1.append(("不一致", iss, [d, f, b], [x["date"], x["front"], x["back"]]))
    fields = ("date", "front", "back", "pool", "sales")
    for iss, p in P.items():
        x = Lm.get(iss)
        if x is None:
            cmp_500.append(("乐彩网没有", iss)); continue
        for k in fields:
            if p[k] != x[k]:
                cmp_500.append((k, iss, p[k], x[k]))
        if p["t1"] != x["base"][0]:
            cmp_500.append(("一等奖", iss, p["t1"], x["base"][0]))
        if p["t2"] != x["base"][1]:
            cmp_500.append(("二等奖", iss, p["t2"], x["base"][1]))
    for iss, p in R.items():
        x = Lm.get(iss)
        if x is None:
            cmp_recent.append(("乐彩网没有", iss)); continue
        for k in fields:
            if p[k] != x[k]:
                cmp_recent.append((k, iss, p[k], x[k]))
        if p["t1"] != x["base"][0] or p["t2"] != x["base"][1]:
            cmp_recent.append(("一二等奖", iss, [p["t1"], p["t2"]], x["base"][:2]))
    missing_in_500 = sorted(set(Lm) - set(P))

    # 5) 规则变化点：每期用到了哪些奖级（注数或奖金非 0），以及追加用到哪些奖级
    def sig(r):
        used = tuple(k + 1 for k in range(9) if (r["base"][k][0] or 0) > 0 or (r["base"][k][1] or 0) > 0)
        add = tuple(k + 1 for k in range(3) if (r["addon"][k][0] or 0) > 0 or (r["addon"][k][1] or 0) > 0)
        return used, add
    eras, cur = [], None
    for r in L:
        u, a = sig(r)
        key = len(u) and max(u)
        if cur is None or key != cur["max_tier"]:
            cur = {"max_tier": key, "first": [r["issue"], r["date"]], "last": None, "n": 0, "addon_tiers": Counter(), "fixed_amounts": {}}
            eras.append(cur)
        cur["last"] = [r["issue"], r["date"]]
        cur["n"] += 1
        cur["addon_tiers"][a] += 1
        for k in range(2, 9):
            amt = r["base"][k][1]
            if amt:
                cur["fixed_amounts"].setdefault(k + 1, Counter())[amt] += 1
    era_out = []
    for e in eras:
        era_out.append({"max_tier": e["max_tier"], "first": e["first"], "last": e["last"], "n": e["n"],
                        "addon_tiers": {",".join(map(str, k)) or "无": v for k, v in e["addon_tiers"].most_common()},
                        "amounts_top": {t: c.most_common(4) for t, c in sorted(e["fixed_amounts"].items())}})

    res.update({"series_17500": s17, "series_v1": sv1, "v1_vs_17500": cmp_v1, "500full_vs_17500": cmp_500[:200], "500full_vs_17500_count": len(cmp_500),
                "500recent_vs_17500": cmp_recent, "issues_not_in_500full": missing_in_500[:20], "eras_by_max_tier": era_out,
                "weekday_counts": dict(Counter(dt.date.fromisoformat(r["date"]).strftime("%a") for r in L))})
    (OUT / "audit_v1.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=list), encoding="utf-8")

    # ---- 摘要 ----
    print("乐彩网：%d 期，%s 至 %s；问题 %d 个；超过 3 天的间隔 %d 处" % (s17["n"], s17["first"], s17["last"], len(s17["problems"]), len(s17["long_gaps"])))
    for p in s17["problems"][:10]:
        print("   ", p)
    print("v1 内置：%d 期，%s 至 %s；问题 %d 个" % (sv1["n"], sv1["first"], sv1["last"], len(sv1["problems"])))
    for p in sv1["problems"][:10]:
        print("   ", p)
    print("v1 内置 vs 乐彩网 不一致：%d" % len(cmp_v1), cmp_v1[:5])
    print("500 全表（%d 期）vs 乐彩网 不一致：%d" % (len(P), len(cmp_500)), cmp_500[:8])
    print("500 最近 %d 期 vs 乐彩网 不一致：%d" % (len(R), len(cmp_recent)), cmp_recent[:5], "| 500 最近页的摇奖用球列：", [(i, R[i]["ballset"]) for i in sorted(R)[-5:]])
    print("乐彩网有、500 全表没有的期：", missing_in_500[:20])
    print("v1 撞号模型：", emb["fit"])
    print("长间隔（休市）：")
    for g in s17["long_gaps"]:
        print("   ", g)
    print("按最高奖级分出的时期：")
    for e in era_out:
        print("   ", e["first"], "→", e["last"], "共", e["n"], "期，最高用到第", e["max_tier"], "等奖；追加用在", e["addon_tiers"])
        print("       固定奖常见金额：", e["amounts_top"])
    print("星期分布：", res["weekday_counts"])


main()
