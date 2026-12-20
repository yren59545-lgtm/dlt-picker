"""撞号模型（crowd model）的特征和目标变量。

浏览器端（JS）会逐条复刻这里的定义，所以每个特征都写成最直白的循环，改动任何一条都要同步改 JS
和 v2/data/models/crowd_testvec.json。

一个组合 = 前区 5 个号 f（升序）+ 后区 2 个号 b（升序）。
"历史" = 目标那一期之前的所有开奖（严格早于它）。动态特征（rep_last、b_rep_last、hot_n）只用历史。

目标变量（每一期开出来的那注号码）：
  y = log((二等奖注数 + 0.5) / E2)，E2 = (销售额 / 2) × P(5+1)
  P(5+1) = [1 / C(35,5)] × [C(2,1)·C(10,1) / C(12,2)]
  y 的意思：开出来的这注号码，实际二等奖注数是"大家都纯随机选号"时的几倍（取对数）。
"""
from __future__ import annotations

import json
import os
import math
import pathlib
from math import comb

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
_DATA = pathlib.Path(os.environ["DLT_DATA_DIR"]) if os.environ.get("DLT_DATA_DIR") else ROOT / "v2" / "data"  # 测试时指向数据副本
DRAWS_PATH = _DATA / "draws_full.json"
RULES_PATH = _DATA / "rules.json"

# 形状特征，顺序固定（导出的模型、JS、测试向量都按这个顺序）
PATTERNS = ["n_consec", "run3", "span_le10", "all_le12", "all_le31", "ap4", "tail_pairs", "same_end3",
            "sym_pairs", "col7_ge3", "row7_ge4", "b_consec", "b_tail_same", "rep_last", "b_rep_last", "hot_n"]
# 旧版 v1（04_fit_crowd.py）的 7 个形状特征
V1_PATTERNS = ["n_consec", "run3", "span_le10", "all_le12", "ap5", "same_end3", "b_consec"]

HOT_WINDOW = 30   # 热号看最近 30 期
HOT_SIZE = 12     # 前 12 名算热号


def pf(k):
    """前区 35 选 5，中 k 个的概率"""
    return comb(5, k) * comb(30, 5 - k) / comb(35, 5)


def pb(j):
    """后区 12 选 2，中 j 个的概率"""
    return comb(2, j) * comb(10, 2 - j) / comb(12, 2)


P51 = pf(5) * pb(1)  # = [1/C(35,5)] * [C(2,1)C(10,1)/C(12,2)]
P52 = pf(5) * pb(2)  # 一等奖


# ---------------------------------------------------------------- 形状特征

def _is_ap(seq):
    """升序序列的相邻差全部相等，且差 >= 2（差为 1 是连号，不算等差）"""
    d = [seq[i + 1] - seq[i] for i in range(len(seq) - 1)]
    return all(x == d[0] for x in d) and d[0] >= 2


def ap4(f):
    """整组 5 个号，或去掉任意一个后剩下的 4 个号（升序），构成公差 >= 2 的等差数列"""
    f = sorted(f)
    if _is_ap(f):
        return 1
    for i in range(5):
        sub = f[:i] + f[i + 1:]
        if _is_ap(sub):
            return 1
    return 0


def ap5_v1(f):
    """旧版 v1 的等差：5 个号的 4 个差全部相等且 >= 2"""
    f = sorted(f)
    return int(_is_ap(f))


def longest_run(f):
    f = sorted(f)
    run = best = 1
    for i in range(4):
        if f[i + 1] - f[i] == 1:
            run += 1
        else:
            run = 1
        best = max(best, run)
    return best


def static_features(f, b):
    """只依赖这注号码本身的特征"""
    f = sorted(f)
    b = sorted(b)
    n_consec = 0
    for i in range(4):
        if f[i + 1] - f[i] == 1:
            n_consec += 1
    tails = [x % 10 for x in f]
    tail_pairs = 0
    sym_pairs = 0
    for i in range(5):
        for j in range(i + 1, 5):
            if tails[i] == tails[j]:
                tail_pairs += 1
            if f[i] + f[j] == 36:
                sym_pairs += 1
    tail_max = max(tails.count(t) for t in tails)
    cols = [(n - 1) % 7 for n in f]
    rows = [(n - 1) // 7 for n in f]
    return {
        "n_consec": n_consec,
        "run3": int(longest_run(f) >= 3),
        "span_le10": int(f[4] - f[0] <= 10),
        "all_le12": int(f[4] <= 12),
        "all_le31": int(f[4] <= 31),
        "ap4": ap4(f),
        "tail_pairs": tail_pairs,
        "same_end3": int(tail_max >= 3),
        "sym_pairs": sym_pairs,
        "col7_ge3": int(max(cols.count(c) for c in cols) >= 3),
        "row7_ge4": int(max(rows.count(r) for r in rows) >= 4),
        "b_consec": int(b[1] - b[0] == 1),
        "b_tail_same": int(b[0] % 10 == b[1] % 10),
    }


def pattern_features(f, b, prev_f=None, prev_b=None, hot=None):
    """16 个形状特征（PATTERNS 顺序）。prev_f/prev_b = 上一期开奖号；hot = 热号集合（12 个）。
    没有上一期（第一期）时 rep_last = b_rep_last = 0；没有历史时 hot_n = 0。"""
    out = static_features(f, b)
    out["rep_last"] = len(set(f) & set(prev_f)) if prev_f else 0
    out["b_rep_last"] = len(set(b) & set(prev_b)) if prev_b else 0
    out["hot_n"] = len(set(f) & set(hot)) if hot else 0
    return {k: out[k] for k in PATTERNS}


def v1_pattern_features(f, b):
    """旧版 v1 的 7 个形状特征（和 04_fit_crowd.py 完全一样）"""
    s = static_features(f, b)
    return {"n_consec": s["n_consec"], "run3": s["run3"], "span_le10": s["span_le10"], "all_le12": s["all_le12"],
            "ap5": ap5_v1(f), "same_end3": s["same_end3"], "b_consec": s["b_consec"]}


def hot_set(window):
    """window：按时间先后排列的 [(期序号, 前区 5 个号), ...]，即目标期之前最近 30 期（历史不足 30 期就全用）。
    35 个号按 出现次数 从多到少排；次数相同，最近一次出现的期序号大的在前（窗口里没出现 = -1）；
    再相同，号码小的在前。取前 12 个，升序返回。窗口为空返回 []。"""
    if not window:
        return []
    count = {n: 0 for n in range(1, 36)}
    last = {n: -1 for n in range(1, 36)}
    for idx, front in window:
        for n in front:
            count[n] += 1
            if idx > last[n]:
                last[n] = idx
    order = sorted(range(1, 36), key=lambda n: (-count[n], -last[n], n))
    return sorted(order[:HOT_SIZE])


# ---------------------------------------------------------------- 数据

def load_json(path):
    return json.loads(pathlib.Path(path).read_text(encoding="utf-8"))


def exclusion_reason(d):
    """返回排除原因（None = 不排除）。
    规则：check.tiers == "待确认" 或 check.sales == "待确认" 的期不进训练也不进评估。
    兼容旧格式（check 是一个字符串）：字符串里含"待确认"就排除。
    另外：销售额缺失/为 0、二等奖注数缺失的期也排除（单独计数）。"""
    c = d.get("check")
    if isinstance(c, dict):
        bad = [k for k in ("tiers", "sales") if c.get(k) == "待确认"]
        if bad:
            return "待确认:" + "+".join(bad)
    elif isinstance(c, str) and "待确认" in c:
        return "待确认:check"
    if not d.get("sales"):
        return "缺销售额"
    t = d.get("tiers") or []
    if len(t) < 2 or t[1] is None or t[1][0] is None:
        return "缺二等奖注数"
    return None


def alt_tier_index(era):
    """备选目标：含"前区中 4 + 后区中 1"的那个奖级（各时期都有）。返回 (下标, 中奖概率)。"""
    for k, t in enumerate(era["tiers"]):
        if [4, 1] in [list(m) for m in t["match"]]:
            p = sum(pf(a) * pb(bb) for a, bb in t["match"])
            return k, p
    raise KeyError(era["id"])


def build_dataset(draws_path=DRAWS_PATH, rules_path=RULES_PATH):
    """逐期计算特征和目标。返回 dict：rows（每期一条）、meta。
    动态特征只用该期之前的开奖（不管那些期是否被排除——号码本身是开出来的事实）。"""
    full = load_json(draws_path)
    rules = load_json(rules_path)
    eras = {e["id"]: e for e in rules["eras"]}
    draws = sorted(full["draws"], key=lambda d: d["issue"])
    dates = [d["date"] for d in draws]
    assert dates == sorted(dates), "期号顺序和日期顺序不一致"
    rows = []
    for i, d in enumerate(draws):
        f = sorted(d["f"])
        b = sorted(d["b"])
        prev = draws[i - 1] if i > 0 else None
        window = [(j, draws[j]["f"]) for j in range(max(0, i - HOT_WINDOW), i)]
        hot = hot_set(window)
        pat = pattern_features(f, b, prev["f"] if prev else None, prev["b"] if prev else None, hot)
        v1p = v1_pattern_features(f, b)
        reason = exclusion_reason(d)
        r = {"i": i, "issue": d["issue"], "date": d["date"], "year": int(d["date"][:4]), "era": d["era"],
             "f": f, "b": b, "pat": pat, "v1pat": v1p, "hot": hot, "excluded": reason}
        if reason is None:
            sales = float(d["sales"])
            n2 = d["tiers"][1][0]
            e2 = sales / 2.0 * P51
            r.update({"sales": sales, "n2": n2, "E2": e2, "y": math.log((n2 + 0.5) / e2),
                      "y_v1": math.log((n2 + 0.5) / (sales / 1e8))})
            n1 = d["tiers"][0][0]
            r["n1"] = n1
            r["E1"] = sales / 2.0 * P52
            k, p = alt_tier_index(eras[d["era"]])
            na = d["tiers"][k][0]
            if na is not None:
                ea = sales / 2.0 * p
                r.update({"n_alt": na, "E_alt": ea, "y_alt": math.log((na + 0.5) / ea), "alt_tier": k + 1})
        rows.append(r)
    meta = {"count": len(draws), "first": draws[0]["issue"], "last": draws[-1]["issue"],
            "last_date": draws[-1]["date"], "fingerprint": full.get("fingerprint"),
            "generated_at": full.get("generated_at")}
    return rows, meta
