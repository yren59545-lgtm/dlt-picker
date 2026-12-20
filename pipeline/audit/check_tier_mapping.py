"""核对奖级对应关系：每期每个奖级的实际中奖注数 ÷ 期望注数（销售额/2 × 该奖级概率）。
对应关系对的话，同一时期里各奖级的比值应该差不多（号码冷热会让单期上下波动，但取中位数后应接近）。
同时检查固定奖级的实际金额是否等于规则金额。"""
import pathlib
import statistics as st
import sys

sys.stdout.reconfigure(encoding="utf-8")
ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline" / "py"))
import rules  # noqa: E402
import sources  # noqa: E402

cache = sorted((ROOT / "pipeline" / "cache").glob("dlt_asc_*.txt"))[-1]
L = sources.parse_17500_full(cache.read_text(encoding="utf-8"))
prev_pool = None
by_era = {}
amount_bad = []
for r in L:
    e = rules.era_of(r["issue"])
    bets = r["sales"] / 2
    d = by_era.setdefault(e["id"], {t["tier"]: [] for t in e["tiers"]})
    for t in e["tiers"]:
        n, amt = r["base"][t["tier"] - 1]
        exp = bets * rules.tier_prob(t)
        if exp > 0 and n is not None:
            d[t["tier"]].append(n / exp)
        want = rules.fixed_amount(e, t, r["issue"], prev_pool)
        if want is not None and n and amt != want:
            amount_bad.append((r["issue"], t["name"], amt, want))
    # 规则里没有的奖级不该有人中
    for k in range(len(e["tiers"]), 9):
        n, amt = r["base"][k]
        if n:
            amount_bad.append((r["issue"], "第%d等奖（这一时期没有）" % (k + 1), n, amt))
    prev_pool = r["pool"]

for eid, d in by_era.items():
    print(eid, "各奖级 实际/期望 的中位数（四分位）：")
    for k, v in d.items():
        q = st.quantiles(v, n=4)
        print("   第%d等奖 %.3f  (%.3f–%.3f)  n=%d" % (k, st.median(v), q[0], q[2], len(v)))
print("固定奖金额和规则不一致：%d 处" % len(amount_bad))
for x in amount_bad[:40]:
    print("   ", x)
