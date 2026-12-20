"""大乐透各时期的游戏规则：哪种"前区中几 + 后区中几"算第几等奖、固定奖金额、追加规则。

时期的分界点由数据确定（每期实际用到的奖级数、固定奖金额，见 pipeline/audit/audit_v1.py 的输出），
奖级对应关系用"按各奖级中奖概率算出的期望注数"逐期核对（pipeline/audit/check_tier_mapping.py）。
规则出处写在 v2/data/rules.json 的 sources 字段里。
"""
from math import comb

# (前区命中, 后区命中) 组合
def pf(k):  # 前区 35 选 5，中 k 个
    return comb(5, k) * comb(30, 5 - k) / comb(35, 5)


def pb(j):  # 后区 12 选 2，中 j 个
    return comb(2, j) * comb(10, 2 - j) / comb(12, 2)


ERAS = [
    {
        "id": "E2007", "name": "2007 年版（八个奖级）", "first": "07001", "last": "14051",
        "tiers": [
            {"tier": 1, "name": "一等奖", "match": [[5, 2]], "kind": "浮动"},
            {"tier": 2, "name": "二等奖", "match": [[5, 1]], "kind": "浮动"},
            {"tier": 3, "name": "三等奖", "match": [[5, 0]], "kind": "浮动"},
            {"tier": 4, "name": "四等奖", "match": [[4, 2]], "kind": "固定", "amount": 3000},
            {"tier": 5, "name": "五等奖", "match": [[4, 1]], "kind": "固定", "amount": 500, "amount_from": {"10015": 600}},
            {"tier": 6, "name": "六等奖", "match": [[4, 0], [3, 2]], "kind": "固定", "amount": 200, "amount_from": {"10015": 100}},
            {"tier": 7, "name": "七等奖", "match": [[3, 1], [2, 2]], "kind": "固定", "amount": 10},
            {"tier": 8, "name": "八等奖", "match": [[3, 0], [2, 1], [1, 2], [0, 2]], "kind": "固定", "amount": 5},
        ],
    },
    {
        "id": "E2014", "name": "2014 年版（六个奖级）", "first": "14052", "last": "19018",
        "tiers": [
            {"tier": 1, "name": "一等奖", "match": [[5, 2]], "kind": "浮动"},
            {"tier": 2, "name": "二等奖", "match": [[5, 1]], "kind": "浮动"},
            {"tier": 3, "name": "三等奖", "match": [[5, 0], [4, 2]], "kind": "浮动"},
            {"tier": 4, "name": "四等奖", "match": [[4, 1], [3, 2]], "kind": "固定", "amount": 200},
            {"tier": 5, "name": "五等奖", "match": [[4, 0], [3, 1], [2, 2]], "kind": "固定", "amount": 10},
            {"tier": 6, "name": "六等奖", "match": [[3, 0], [2, 1], [1, 2], [0, 2]], "kind": "固定", "amount": 5},
        ],
    },
    {
        "id": "E2019", "name": "2019 年版（九个奖级）", "first": "19019", "last": "26013",
        "tiers": [
            {"tier": 1, "name": "一等奖", "match": [[5, 2]], "kind": "浮动"},
            {"tier": 2, "name": "二等奖", "match": [[5, 1]], "kind": "浮动"},
            {"tier": 3, "name": "三等奖", "match": [[5, 0]], "kind": "固定", "amount": 10000},
            {"tier": 4, "name": "四等奖", "match": [[4, 2]], "kind": "固定", "amount": 3000},
            {"tier": 5, "name": "五等奖", "match": [[4, 1]], "kind": "固定", "amount": 300},
            {"tier": 6, "name": "六等奖", "match": [[3, 2]], "kind": "固定", "amount": 200},
            {"tier": 7, "name": "七等奖", "match": [[4, 0]], "kind": "固定", "amount": 100},
            {"tier": 8, "name": "八等奖", "match": [[3, 1], [2, 2]], "kind": "固定", "amount": 15},
            {"tier": 9, "name": "九等奖", "match": [[3, 0], [2, 1], [1, 2], [0, 2]], "kind": "固定", "amount": 5},
        ],
    },
    {
        "id": "E2026", "name": "2026 年版（七个奖级）", "first": "26014", "last": None,
        "pool_threshold": 800_000_000,
        "tiers": [
            {"tier": 1, "name": "一等奖", "match": [[5, 2]], "kind": "浮动"},
            {"tier": 2, "name": "二等奖", "match": [[5, 1]], "kind": "浮动"},
            {"tier": 3, "name": "三等奖", "match": [[5, 0], [4, 2]], "kind": "固定", "amount": 5000, "amount_high": 6666},
            {"tier": 4, "name": "四等奖", "match": [[4, 1]], "kind": "固定", "amount": 300, "amount_high": 380},
            {"tier": 5, "name": "五等奖", "match": [[4, 0], [3, 2]], "kind": "固定", "amount": 150, "amount_high": 200},
            {"tier": 6, "name": "六等奖", "match": [[3, 1], [2, 2]], "kind": "固定", "amount": 15, "amount_high": 18},
            {"tier": 7, "name": "七等奖", "match": [[3, 0], [2, 1], [1, 2], [0, 2]], "kind": "固定", "amount": 5, "amount_high": 7},
        ],
    },
]


def era_of(issue: str) -> dict:
    for e in ERAS:
        if issue >= e["first"] and (e["last"] is None or issue <= e["last"]):
            return e
    raise KeyError(issue)


def tier_prob(t: dict) -> float:
    return sum(pf(a) * pb(b) for a, b in t["match"])


def tier_of(era: dict, fh: int, bh: int):
    for t in era["tiers"]:
        if [fh, bh] in t["match"]:
            return t
    return None


def fixed_amount(era: dict, t: dict, issue: str, prev_pool):
    """固定奖级的规则金额。2026 年版：上一期开奖后的奖池 ≥ 8 亿时用高档（数据核对：132 期全部吻合）。"""
    if t["kind"] != "固定":
        return None
    amt = t["amount"]
    for k, v in sorted(t.get("amount_from", {}).items()):
        if issue >= k:
            amt = v
    if "amount_high" in t and prev_pool is not None and prev_pool >= era["pool_threshold"]:
        amt = t["amount_high"]
    return amt
