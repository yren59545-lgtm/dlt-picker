"""把 500 全表和乐彩网的不一致按类型分开：差 1 元的四舍五入、奖池被取整到万元、真正对不上的；再列出奖级数据里的怪值。"""
import json, pathlib, sys
from collections import Counter
sys.stdout.reconfigure(encoding="utf-8")
ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline" / "py"))
import sources  # noqa: E402

a = json.loads((ROOT / "pipeline" / "audit" / "out" / "audit_v1.json").read_text(encoding="utf-8"))
print("记录的不一致条数", a["500full_vs_17500_count"], "（json 里只存了前 200 条，这里重新全算）")

import csv
cache = sorted((ROOT / "pipeline" / "cache").glob("dlt_asc_*.txt"))[-1]
L = {r["issue"]: r for r in sources.parse_17500_full(cache.read_text(encoding="utf-8"))}
n = lambda s: None if s.strip() in ("", "-") else int(s.replace(",", ""))  # noqa: E731
cat = Counter(); real = []
for r in csv.DictReader(open(sys.argv[1], encoding="utf-8-sig")):
    x = L[r["issue"]]
    pairs = {"date": (r["date"], x["date"]), "front": ([int(r["f%d" % k]) for k in range(1, 6)], x["front"]), "back": ([int(r["b1"]), int(r["b2"])], x["back"]),
             "pool": (n(r["extra1"]), x["pool"]), "sales": (n(r["extra6"]), x["sales"]),
             "t1": ([n(r["extra2"]), n(r["extra3"])], x["base"][0]), "t2": ([n(r["extra4"]), n(r["extra5"])], x["base"][1])}
    for k, (p, q) in pairs.items():
        if p == q:
            continue
        if k in ("pool", "sales") and p is not None and q is not None and abs(p - q) <= 1:
            cat[k + "：差 1 元"] += 1
        elif k == "pool" and p is not None and q is not None and q % 10000 == 0 and abs(p - q) < 10000:
            cat["pool：乐彩网取整到万元"] += 1
        elif k == "pool" and p is not None and q is not None and p % 10000 == 0 and abs(p - q) < 10000:
            cat["pool：500 取整到万元"] += 1
        else:
            cat[k + "：真不一致"] += 1
            real.append((r["issue"], k, p, q))
print(dict(cat))
print("真不一致的期（最多 60 条）：")
for t in real[:60]:
    print("   ", t)
print("真不一致涉及的期数：", len(set(t[0] for t in real)), sorted(set(t[0] for t in real))[:80])

print("\n奖级怪值：")
for iss, x in sorted(L.items()):
    y = int(iss[:2])
    if "19019" <= iss <= "26013":
        if x["base"][2][1] not in (10000, 0, None):
            print("   三等奖金额不是 10000：", iss, x["date"], x["base"][2])
        if (x["addon"][2][0] or 0) > 0:
            print("   这一时期不该有三等奖追加：", iss, x["date"], x["addon"])
    if "07001" <= iss <= "14051":
        pass
# 第一时期里五、六等奖金额从哪一期开始变
prev = None
for iss, x in sorted(L.items()):
    if iss > "14051":
        break
    cur = (x["base"][4][1], x["base"][5][1])
    if cur != prev:
        print("   五、六等奖金额变为", cur, "从", iss, x["date"])
        prev = cur
# 2026 时期：奖池 ≥ 8 亿与固定奖金额是否对应（规则按“当期奖池”还是“上期奖池”要核实）
print("\n2026 年固定奖档位和奖池的关系（三等奖金额 vs 本期奖池、上期奖池）：")
items = sorted(L.items())
bad = 0
for i, (iss, x) in enumerate(items):
    if iss < "26014":
        continue
    prev_pool = items[i - 1][1]["pool"]
    hi = x["base"][2][1] == 6666
    if hi != (prev_pool >= 800_000_000):
        bad += 1
        print("   对不上（按上期奖池）：", iss, x["base"][2][1], "上期奖池", prev_pool, "本期奖池", x["pool"])
print("   按上期奖池判断对不上的期数：", bad)
