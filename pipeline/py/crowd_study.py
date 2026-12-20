"""撞号模型：按年份滚动训练（walk-forward）+ 样本外评估 + 导出。

    python pipeline/py/crowd_study.py [--workers 12] [--boot 2000] [--coef-boot 200] [--cache <pickle 路径>]

每次运行现读 v2/data/draws_full.json 和 v2/data/rules.json，写出：
  v2/data/models/crowd_wf.json       冠军模型族 + 旧版做法（B1）每个测试年份的参数，外加 2027 年实盘用的一条
  v2/data/models/crowd_eval.json     所有模型、所有年份的指标
  v2/data/models/crowd_testvec.json  给 JS 复刻核对用的 60 条测试向量（另附热号集合的测试）
  pipeline/audit/out/crowd_report.md 中文报告（由 crowd_report.py 生成）

协议（绝不偷看未来）：
  · 测试年份 Y = 2010..2026；训练只用 日期 < Y-01-01 的期。
  · 超参数只在训练集内部调：训练集最后两年依次当验证年（只用验证年之前的数据训练），
    按"去掉验证年均值后的均方误差"选。所有模型族用同一个准则。
  · 标准化只用训练数据；年份固定效应在训练数据里估，预测 Y 年用最后一个训练年份（Y-1）的水平。
  · 2027 条目：用 2026 年最后一期为止的全部数据训练，超参数同样只用内部验证（2025、2026）选。
  · 动态特征（追上期、热号）只用该期之前的开奖。
"""
from __future__ import annotations

import os

for _v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_v, "1")

import csv  # noqa: E402
import datetime as dt  # noqa: E402
import json  # noqa: E402
import math  # noqa: E402
import pathlib  # noqa: E402
import pickle  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402
from concurrent.futures import ProcessPoolExecutor, as_completed  # noqa: E402

import numpy as np  # noqa: E402
from scipy.stats import spearmanr  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")
HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import crowd_features as cf  # noqa: E402
import crowd_models as cm  # noqa: E402

MODELS_DIR = ROOT / "v2" / "data" / "models"
REPORT_PATH = ROOT / "pipeline" / "audit" / "out" / "crowd_report.md"
V1_CSV = pathlib.Path(r"E:\一些奇怪的想法\大乐透开奖规律分析\data\大乐透历史开奖_07001-26124.csv")
TEST_YEARS = list(range(2010, 2027))
LIVE_YEAR = 2027
ENTRY_YEARS = TEST_YEARS + [LIVE_YEAR]
CN = dt.timezone(dt.timedelta(hours=8))
C_V1 = math.log(1e8) - math.log(2.0 / cf.P51)  # y = y_v1 - C_V1（两个目标只差一个常数）
Z80 = 1.2815515655446004  # 标准正态 90% 分位数（80% 区间）

LOGLIN = ["ridge", "enet", "poisson", "negbin", "ridge_alt4"]
# 冠军候选（运行前定好，不看结果改）：四个对数线性族 + 用"4+1 奖级"当训练目标的 Ridge（同属 Ridge 族）
CANDIDATES = ["ridge", "enet", "poisson", "negbin", "ridge_alt4"]
TREES = ["rf", "hgb", "lgbm", "xgb", "cat"]
TASK_FAMILIES = ["v1"] + LOGLIN + TREES
MODEL_ORDER = ["b0", "b0_mean", "v1"] + LOGLIN + TREES
LABEL = {
    "b0": "B0 常数（上一年水平）", "b0_mean": "B0' 常数（训练期总均值）", "v1": "B1 旧版做法（Ridge λ=1）",
    "ridge": "Ridge", "enet": "ElasticNet", "poisson": "Poisson 回归", "negbin": "负二项回归",
    "ridge_alt4": "Ridge（用 4+1 奖级训练）", "rf": "随机森林", "hgb": "HistGradientBoosting", "lgbm": "LightGBM",
    "xgb": "XGBoost", "cat": "CatBoost",
}
EXPORT_NAME = {"ridge": "ridge", "enet": "enet", "poisson": "poisson", "negbin": "negbin", "ridge_alt4": "ridge-alt4",
               "v1": "v1-recipe"}

GRIDS = {
    "ridge": [{"alpha": float(a)} for a in np.logspace(-1, 5, 25)],
    "ridge_alt4": [{"alpha": float(a)} for a in np.logspace(-1, 5, 25)],
    "enet": [{"alpha": float(a), "l1_ratio": r} for r in (0.1, 0.5, 0.9) for a in np.logspace(-4, 0, 17)],
    "poisson": [{"lam": float(v)} for v in np.logspace(-1, 7, 17)],
    "negbin": [{"lam": float(v)} for v in np.logspace(-1, 7, 17)],
    "rf": [{"max_depth": d, "min_samples_leaf": m} for d in (3, 6, None) for m in (25, 100)],
    "hgb": [{"max_iter": it, "max_leaf_nodes": ln} for it in (50, 150, 400) for ln in (4, 8)],
    "lgbm": [{"n_estimators": n, "num_leaves": nl} for n in (50, 150, 400) for nl in (4, 8)],
    "xgb": [{"n_estimators": n, "max_depth": d} for n in (50, 150, 400) for d in (2, 3)],
    "cat": [{"iterations": n, "depth": d} for n in (100, 300, 600) for d in (2, 4)],
}
COST = {"rf": 9, "cat": 6, "negbin": 5, "hgb": 4, "xgb": 4, "lgbm": 3, "poisson": 2}


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def fnum(x, k=6):
    if x is None:
        return None
    x = float(x)
    if not math.isfinite(x):
        return None
    return round(x, k)


# ====================================================================== 数据

def load_arrays():
    rows, meta = cf.build_dataset()
    N = len(rows)
    F = np.zeros((N, 35))
    B = np.zeros((N, 12))
    for i, r in enumerate(rows):
        for x in r["f"]:
            F[i, x - 1] = 1.0
        for x in r["b"]:
            B[i, x - 1] = 1.0
    P = np.array([[r["pat"][k] for k in cf.PATTERNS] for r in rows], float)
    V1P = np.array([[r["v1pat"][k] for k in cf.V1_PATTERNS] for r in rows], float)
    g = lambda k: np.array([r.get(k, np.nan) for r in rows], float)  # noqa: E731
    D = {
        "X": np.hstack([F, B, P]), "Xv1": np.hstack([F, B, V1P]),
        "ok": np.array([r["excluded"] is None for r in rows]),
        "years": np.array([r["year"] for r in rows]),
        "y": g("y"), "y_v1": g("y_v1"), "y_alt": g("y_alt"), "n2": g("n2"), "E2": g("E2"), "n1": g("n1"), "E1": g("E1"),
        "issues": [r["issue"] for r in rows], "dates": [r["date"] for r in rows],
    }
    assert not np.any(np.isnan(D["y_alt"][D["ok"]])), "备选目标有缺失"
    return D, rows, meta


# ====================================================================== 训练（在子进程里跑）

_D = None


def _init(data):
    global _D
    _D = data


def fit_family(family, h, idx):
    D = _D
    X, y, yrs = D["X"][idx], D["y"][idx], D["years"][idx]
    if family == "ridge":
        return cm.fit_ridge_fe(X, y, yrs, h["alpha"])
    if family == "ridge_alt4":
        return cm.fit_ridge_alt(X, y, D["y_alt"][idx], yrs, h["alpha"])
    if family == "enet":
        return cm.enet_path_fe(X, y, yrs, h["l1_ratio"], [h["alpha"]])[0]
    if family in ("poisson", "negbin"):
        return cm.fit_glm_fe(X, D["n2"][idx], D["E2"][idx], y, yrs, h["lam"], family)
    if family in TREES:
        return cm.fit_tree_fe(family, h, X, y, yrs, seed=0, n_jobs=2)
    raise KeyError(family)


def tune(family, tr):
    """训练集内部验证：最后两个训练年份依次当验证年。准则 = 验证年内去均值后的平方误差（两年合计 / 总期数）。"""
    D = _D
    grid = GRIDS[family]
    yrs = D["years"]
    tr_years = sorted(set(yrs[tr].tolist()))
    folds = tr_years[-2:]
    sse = np.zeros(len(grid))
    cnt = 0
    for v in folds:
        itr = tr[yrs[tr] < v]
        iva = tr[yrs[tr] == v]
        if len(itr) == 0 or len(iva) == 0:
            continue
        lv = int(yrs[itr].max())
        yv = D["y"][iva]
        yvd = yv - yv.mean()
        if family == "enet":
            for r in sorted(set(h["l1_ratio"] for h in grid)):
                ks = [k for k, h in enumerate(grid) if h["l1_ratio"] == r]
                mods = cm.enet_path_fe(D["X"][itr], D["y"][itr], yrs[itr], r, [grid[k]["alpha"] for k in ks])
                for k, m in zip(ks, mods):
                    p = cm.predict(m, D["X"][iva], lv)
                    sse[k] += np.sum((yvd - (p - p.mean())) ** 2)
        else:
            for k, h in enumerate(grid):
                m = fit_family(family, h, itr)
                p = cm.predict(m, D["X"][iva], lv)
                sse[k] += np.sum((yvd - (p - p.mean())) ** 2)
        cnt += len(iva)
    k = int(np.argmin(sse))
    return grid[k], {"folds": folds, "n_val": cnt, "best_index": k, "best_mse": float(sse[k] / cnt),
                     "grid_mse": [float(v / cnt) for v in sse]}


def run_task(family, Y):
    D = _D
    t0 = time.time()
    ok, yrs = D["ok"], D["years"]
    tr = np.where(ok & (yrs < Y))[0]
    te = np.where(ok & (yrs == Y))[0]
    last = int(yrs[tr].max())
    allbefore = np.where(yrs < Y)[0]
    res = {"family": family, "Y": Y, "n_train": int(len(tr)), "test_idx": te.tolist(), "last_year": last,
           "trained_through": {"issue": D["issues"][tr[-1]], "date": D["dates"][tr[-1]]},
           "excluded_in_window": int(len(allbefore) - len(tr))}
    if family == "v1":
        m = cm.fit_v1_recipe(D["Xv1"][tr], D["y_v1"][tr], yrs[tr], 1.0)
        pred = D["Xv1"][te] @ m["beta"] + m["year_coef"][last] - C_V1
        res.update(hyper={"lambda": 1.0}, beta=m["beta"].tolist(), level=m["year_coef"][last] - C_V1,
                   pred=pred.tolist())
    else:
        h, cv = tune(family, tr)
        m = fit_family(family, h, tr)
        pred = cm.predict(m, D["X"][te], last) if len(te) else np.zeros(0)
        res.update(hyper=dict(h), cv=cv, pred=np.asarray(pred).tolist(), level=m["levels"][last])
        if family in LOGLIN:
            res["beta"] = m["beta"].tolist()
            if "glm_levels" in m:
                res["glm_level"] = m["glm_levels"][last]
                if m.get("nb_alpha") is not None:
                    res["hyper"]["nb_alpha"] = m["nb_alpha"]
            if "stage2_k" in m:
                res["hyper"]["stage2_k"] = m["stage2_k"]
    res["seconds"] = time.time() - t0
    return res


def run_boot(family, h, seed):
    """系数的自助法：全部可用数据按年内重抽样，固定超参数重新拟合，返回系数。"""
    D = _D
    ok, yrs = D["ok"], D["years"]
    idx = np.where(ok)[0]
    rng = np.random.default_rng(seed)
    parts = []
    for t in sorted(set(yrs[idx].tolist())):
        g = idx[yrs[idx] == t]
        parts.append(g[rng.integers(0, len(g), len(g))])
    s = np.sort(np.concatenate(parts))
    m = fit_family(family, h, s)
    return m["beta"].tolist()


# ====================================================================== 指标

def spearman(a, b):
    if len(a) < 3 or np.ptp(a) < 1e-12 or np.ptp(b) < 1e-12:
        return None
    return float(spearmanr(a, b)[0])


def r2(y, p):
    return float(1 - np.sum((y - p) ** 2) / np.sum((y - y.mean()) ** 2))


def demean_by_year(v, yrs):
    out = v.astype(float).copy()
    for t in np.unique(yrs):
        m = yrs == t
        out[m] -= v[m].mean()
    return out


def slope(x, y):
    xc = x - x.mean()
    sxx = float(xc @ xc)
    if sxx < 1e-15:
        return None, None
    b = float(xc @ (y - y.mean()) / sxx)
    resid = (y - y.mean()) - b * xc
    se = math.sqrt(float(resid @ resid) / (len(x) - 2) / sxx)
    return b, se


def quartile_labels(pred, yrs):
    q = np.full(len(pred), -1)
    for t in np.unique(yrs):
        m = np.where(yrs == t)[0]
        if np.ptp(pred[m]) < 1e-12:
            return None
        r = np.argsort(np.argsort(pred[m], kind="stable"), kind="stable")
        q[m] = (4 * r) // len(m)
    return q


def boot_matrix(yrs, B, seed=20261220):
    rng = np.random.default_rng(seed)
    groups = [np.where(yrs == t)[0] for t in sorted(set(yrs.tolist()))]
    out = np.empty((B, len(yrs)), dtype=np.int32)
    for b in range(B):
        out[b] = np.concatenate([g[rng.integers(0, len(g), len(g))] for g in groups])
    return out


def ci(v):
    v = np.asarray(v, float)
    v = v[np.isfinite(v)]
    return [fnum(np.percentile(v, 2.5)), fnum(np.percentile(v, 97.5))]


def lift_block(val, q, BI):
    """val：每期一个数（例如实际/期望注数比）。q：年内四分位（0 = 预测最冷门的 25%）。返回点估计和 95% 自助法区间。"""
    def stats(vv, qq):
        low = vv[qq == 0].mean()
        high = vv[qq == 3].mean()
        allm = vv.mean()
        return low, high, allm

    low, high, allm = stats(val, q)
    V = val[BI]
    Q = q[BI]
    m0 = Q == 0
    m3 = Q == 3
    bl = (V * m0).sum(1) / m0.sum(1)
    bh = (V * m3).sum(1) / m3.sum(1)
    ba = V.mean(1)
    return {
        "lowest_q_mean": fnum(low), "highest_q_mean": fnum(high), "all_mean": fnum(allm),
        "lowest_q_ci": ci(bl), "highest_q_ci": ci(bh), "all_ci": ci(ba),
        "low_vs_all": {"est": fnum(low / allm), "ci": ci(bl / ba)},
        "high_vs_all": {"est": fnum(high / allm), "ci": ci(bh / ba)},
        "low_vs_high": {"est": fnum(low / high), "ci": ci(bl / bh)},
        "n_lowest": int((q == 0).sum()), "n_highest": int((q == 3).sum()), "n_all": int(len(q)),
    }


def evaluate(pred, D, pos_idx, b0pred, BI):
    """pred 和 pos_idx 对齐（pos_idx = 测试期在全表里的下标，2010–2026 年）。"""
    y = D["y"][pos_idx]
    yrs = D["years"][pos_idx]
    n1 = D["n1"][pos_idx]
    E1 = D["E1"][pos_idx]
    ratio = np.exp(y)
    res = y - pred
    yd = demean_by_year(y, yrs)
    pd_ = demean_by_year(pred, yrs)
    out = {"n": int(len(y))}
    per_year = []
    sp_list = []
    for t in TEST_YEARS:
        m = yrs == t
        if not m.any():
            continue
        yy, pp, bb = y[m], pred[m], b0pred[m]
        ydd, pdd = yy - yy.mean(), pp - pp.mean()
        sp = spearman(pp, yy)
        if sp is not None:
            sp_list.append(sp)
        qy = quartile_labels(pp, np.full(m.sum(), t))
        sl, _ = slope(pp, yy)
        per_year.append({
            "year": t, "n": int(m.sum()), "mean_y": fnum(yy.mean()), "mean_pred": fnum(pp.mean()),
            "r2": fnum(r2(yy, pp)), "r2_vs_b0": fnum(1 - np.sum((yy - pp) ** 2) / np.sum((yy - bb) ** 2)),
            "r2_within": fnum(1 - np.sum((ydd - pdd) ** 2) / np.sum(ydd ** 2)),
            "mae": fnum(np.mean(np.abs(yy - pp))), "rmse": fnum(np.sqrt(np.mean((yy - pp) ** 2))),
            "spearman": fnum(sp), "slope_within": fnum(sl),
            "lift_low_vs_all": fnum(np.exp(yy)[qy == 0].mean() / np.exp(yy).mean()) if qy is not None else None,
        })
    out["per_year"] = per_year
    sse, sse0 = float(np.sum(res ** 2)), float(np.sum((y - b0pred) ** 2))
    out["pooled"] = {
        "r2": fnum(r2(y, pred)), "r2_vs_b0": fnum(1 - sse / sse0),
        "r2_within": fnum(1 - np.sum((yd - pd_) ** 2) / np.sum(yd ** 2)),
        "mae": fnum(np.mean(np.abs(res))), "rmse": fnum(np.sqrt(np.mean(res ** 2))),
        "spearman_pooled": fnum(spearman(pred, y)),
        "spearman_within_mean": fnum(np.mean(sp_list)) if sp_list else None,
        "spearman_within_sd": fnum(np.std(sp_list, ddof=1)) if len(sp_list) > 1 else None,
        "spearman_within_t": fnum(np.mean(sp_list) / (np.std(sp_list, ddof=1) / math.sqrt(len(sp_list)))) if len(sp_list) > 1 else None,
        "spearman_within_years_positive": int(sum(1 for s in sp_list if s > 0)) if sp_list else None,
        "spearman_within_years": len(sp_list),
    }
    # 校准：预测值十等分
    cal = []
    rk = np.argsort(np.argsort(pred, kind="stable"), kind="stable")
    binp = (10 * rk) // len(pred)
    for k in range(10):
        m = binp == k
        cal.append({"bin": k + 1, "n": int(m.sum()), "mean_pred": fnum(pred[m].mean()), "mean_y": fnum(y[m].mean()),
                    "mean_ratio": fnum(ratio[m].mean())})
    calw = []
    rk = np.argsort(np.argsort(pd_, kind="stable"), kind="stable")
    binw = (10 * rk) // len(pred)
    for k in range(10):
        m = binw == k
        calw.append({"bin": k + 1, "n": int(m.sum()), "mean_pred_dm": fnum(pd_[m].mean()), "mean_y_dm": fnum(yd[m].mean())})
    sp_, se_ = slope(pred, y)
    sw_, sew_ = slope(pd_, yd)
    out["calibration"] = {"bins_pooled": cal, "bins_within_year": calw, "slope_pooled": fnum(sp_), "slope_pooled_se": fnum(se_),
                          "slope_within": fnum(sw_), "slope_within_se": fnum(sew_)}
    # 分位数风险：年内按预测值四等分
    q = quartile_labels(pred, yrs)
    if q is None:
        out["lift"] = None
        out["tier1"] = None
    else:
        out["lift"] = lift_block(ratio, q, BI)
        out["tier1"] = {"count_per_draw": lift_block(n1, q, BI), "ratio_to_expected": lift_block(n1 / E1, q, BI)}
    # 单个预测的不确定性
    rec = yrs >= 2020
    early = yrs < 2020
    sd_all, sd_rec, sd_early = float(np.std(res)), float(np.std(res[rec])), float(np.std(res[early]))
    cover = float(np.mean(np.abs(res[rec] - res[early].mean()) <= Z80 * sd_early))
    out["interval"] = {
        "resid_mean": fnum(res.mean()), "resid_sd": fnum(sd_all), "resid_sd_2020_2026": fnum(sd_rec),
        "pi80_ratio_mult_all": [fnum(math.exp(-Z80 * sd_all)), fnum(math.exp(Z80 * sd_all))],
        "pi80_ratio_mult_2020_2026": [fnum(math.exp(-Z80 * sd_rec)), fnum(math.exp(Z80 * sd_rec))],
        "resid_q10_q90_2020_2026": [fnum(np.percentile(res[rec], 10)), fnum(np.percentile(res[rec], 90))],
        "pi80_from_2010_2019_coverage_on_2020_2026": fnum(cover),
    }
    return out


def stability(entries):
    """相邻两次年度重训，35 个前区系数的相关系数"""
    ys = sorted(entries)
    pairs = []
    for a, b in zip(ys[:-1], ys[1:]):
        fa = np.array(entries[a][:35])
        fb = np.array(entries[b][:35])
        if np.ptp(fa) < 1e-12 or np.ptp(fb) < 1e-12:
            pairs.append({"from": a, "to": b, "corr": None})
        else:
            pairs.append({"from": a, "to": b, "corr": fnum(np.corrcoef(fa, fb)[0, 1])})
    vals = [p["corr"] for p in pairs if p["corr"] is not None]
    return {"pairs": pairs, "mean": fnum(np.mean(vals)) if vals else None, "min": fnum(np.min(vals)) if vals else None}


# ====================================================================== 导出

def make_entry(family, r):
    beta = np.array(r["beta"])
    if family == "v1":
        feats = list(cf.V1_PATTERNS)
    else:
        feats = list(cf.PATTERNS)
    front = beta[:35]
    back = beta[35:47]
    pat = beta[47:47 + len(feats)]
    mf, mb = front.mean(), back.mean()
    intercept = 5 * mf + 2 * mb
    e = {
        "family": EXPORT_NAME[family], "version": "crowd-%s-%d" % (EXPORT_NAME[family], r["Y"]), "test_year": r["Y"],
        "trained_through": r["trained_through"], "n_train": r["n_train"],
        "hyper": {k: (fnum(v, 8) if isinstance(v, float) else v) for k, v in r["hyper"].items()},
        "intercept": fnum(intercept), "level_last_year": fnum(r["level"]), "level_year": r["last_year"],
        "front": [fnum(v) for v in front - mf], "back": [fnum(v) for v in back - mb],
        "pattern": {k: fnum(v) for k, v in zip(feats, pat)}, "features": feats,
        "excluded_draws": r["excluded_in_window"],
    }
    if "glm_level" in r:
        e["glm_level_last_year"] = fnum(r["glm_level"])
    return e


def entry_score(e, feats_dict, f, b):
    s = e["intercept"] + e["level_last_year"]
    s += sum(e["front"][n - 1] for n in f)
    s += sum(e["back"][n - 1] for n in b)
    s += sum(e["pattern"][k] * feats_dict[k] for k in e["features"])
    return s


EDGE_CASES = [
    ([1, 2, 3, 4, 5], [1, 2]), ([31, 32, 33, 34, 35], [11, 12]), ([5, 10, 15, 20, 25], [3, 8]),
    ([3, 7, 11, 15, 30], [1, 11]), ([1, 8, 15, 22, 29], [2, 12]), ([1, 2, 18, 34, 35], [6, 7]),
    ([6, 12, 18, 24, 30], [4, 9]), ([4, 8, 14, 18, 28], [8, 10]), ([10, 12, 20, 22, 30], [5, 10]),
    ([10, 12, 15, 18, 20], [3, 4]), ([10, 12, 15, 18, 21], [3, 5]), ([2, 5, 7, 9, 12], [1, 3]),
    ([2, 5, 7, 9, 13], [1, 3]), ([3, 9, 17, 25, 31], [7, 12]), ([3, 9, 17, 25, 32], [7, 12]),
    ([8, 9, 10, 11, 30], [2, 3]), ([3, 10, 17, 20, 33], [6, 11]), ([1, 2, 3, 4, 20], [9, 10]),
    ([2, 4, 6, 8, 35], [1, 12]), ([1, 4, 7, 9, 10], [4, 5]), ([7, 14, 21, 28, 35], [7, 8]),
    ([5, 6, 15, 25, 35], [5, 6]),
]


def build_testvec(entries_by_year, rows):
    """冠军模型 2027 条目、2026 条目各 30 条。上一期和热号：大多数用真实的（2027 用数据里最后一期，
    2026 用 2025 年最后一期），少数故意造出"全重复/全是热号/一个都不是"的情况。"""
    out = []
    rng = np.random.default_rng(7)
    for Y in (LIVE_YEAR, 2026):
        e = entries_by_year[Y]
        before = [r for r in rows if r["year"] < Y]
        prev = before[-1]
        win = [(r["i"], r["f"]) for r in before[-cf.HOT_WINDOW:]]
        hot = cf.hot_set(win)
        cases = []
        for k, (f, b) in enumerate(EDGE_CASES):
            pf_, pb_, hh = prev["f"], prev["b"], hot
            if k == 3:
                pf_, pb_ = list(f), list(b)  # 和上一期完全一样：rep_last=5, b_rep_last=2
            if k == 7:
                hh = sorted(list(f) + [x for x in hot if x not in f][:7])  # 5 个都是热号
            if k == 11:
                hh = [x for x in range(1, 36) if x not in f][:12]  # 一个热号都没有
            if k == 15:
                pf_, pb_ = [8, 9, 10, 25, 26], [2, 9]
            cases.append((f, b, pf_, pb_, hh))
        while len(cases) < 30:
            f = sorted((rng.choice(35, 5, replace=False) + 1).tolist())
            b = sorted((rng.choice(12, 2, replace=False) + 1).tolist())
            cases.append((f, b, prev["f"], prev["b"], hot))
        for f, b, pf_, pb_, hh in cases:
            feats = cf.pattern_features(f, b, pf_, pb_, hh)
            out.append({"model_version": e["version"], "f": list(f), "b": list(b), "prev_f": list(pf_), "prev_b": list(pb_),
                        "hot": list(hh), "features": feats, "score": round(entry_score(e, feats, f, b), 9)})
    # 热号集合本身的测试（JS 的 hotSet 要和这里一致）
    hot_tests = []
    for Y in (LIVE_YEAR, 2026):
        before = [r for r in rows if r["year"] < Y]
        win = before[-cf.HOT_WINDOW:]
        hot_tests.append({"note": "%d 条目用的热号：%s 到 %s 共 %d 期" % (Y, win[0]["issue"], win[-1]["issue"], len(win)),
                          "window_fronts": [r["f"] for r in win], "hot": cf.hot_set([(r["i"], r["f"]) for r in win])})
    synth = [
        ("空窗口（第一期）", []),
        ("只有一期历史", [[22, 24, 29, 31, 35]]),
        ("并列：先比最近出现，再比号码大小", [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12, 13, 14, 15], [1, 6, 11, 16, 17]]),
    ]
    for note, w in synth:
        hot_tests.append({"note": note, "window_fronts": w, "hot": cf.hot_set(list(enumerate(w)))})
    return out, hot_tests


# ====================================================================== v1 样本内 R²（原样复算）

def v1_insample(F, Bk, years, w2, sales):
    y = np.log((w2 + 0.5) / (sales / 1e8))
    N = len(y)
    yrs = sorted(set(years.tolist()))
    Xf = np.zeros((N, 35))
    np.put_along_axis(Xf, F - 1, 1.0, axis=1)
    Xb = np.zeros((N, 12))
    np.put_along_axis(Xb, Bk - 1, 1.0, axis=1)
    Xp = np.array([[cf.v1_pattern_features(F[i].tolist(), Bk[i].tolist())[k] for k in cf.V1_PATTERNS] for i in range(N)], float)
    Xy = np.array([[1.0 if years[i] == t else 0.0 for t in yrs] for i in range(N)])
    X = np.hstack([Xf, Xb, Xp, Xy])
    beta = np.linalg.solve(X.T @ X + np.eye(X.shape[1]), X.T @ y)
    ss_tot = ((y - y.mean()) ** 2).sum()
    r2_full = 1 - ((y - X @ beta) ** 2).sum() / ss_tot
    by = np.linalg.solve(Xy.T @ Xy + np.eye(Xy.shape[1]), Xy.T @ y)
    r2_year = 1 - ((y - Xy @ by) ** 2).sum() / ss_tot
    return {"n": int(N), "r2": fnum(r2_full, 4), "r2_year_only": fnum(r2_year, 4)}


def v1_recompute(D, rows):
    out = {}
    if V1_CSV.exists():
        rr = list(csv.DictReader(open(V1_CSV, encoding="utf-8-sig")))
        F = np.array([[int(r["前区%d" % k]) for k in range(1, 6)] for r in rr])
        Bk = np.array([[int(r["后区1"]), int(r["后区2"])] for r in rr])
        years = np.array([int(r["开奖日期"][:4]) for r in rr])
        num = lambda s: float(s.replace(",", "").strip())  # noqa: E731
        w2 = np.array([num(r["二等奖注数"]) for r in rr])
        sales = np.array([num(r["总销量(元)"]) for r in rr])
        out["original_csv"] = dict(v1_insample(F, Bk, years, w2, sales), source=V1_CSV.name,
                                   issues="%s–%s" % (rr[0]["期号"], rr[-1]["期号"]))
    ok = D["ok"]
    sel = [r for r, o in zip(rows, ok) if o]
    F = np.array([r["f"] for r in sel])
    Bk = np.array([r["b"] for r in sel])
    years = np.array([r["year"] for r in sel])
    w2 = np.array([r["n2"] for r in sel], float)
    sales = np.array([r["sales"] for r in sel], float)
    out["current_data"] = dict(v1_insample(F, Bk, years, w2, sales), issues="%s–%s" % (sel[0]["issue"], sel[-1]["issue"]))
    return out


# ====================================================================== 主流程

def main():
    workers = int(arg("--workers", "12"))
    nboot = int(arg("--boot", "2000"))
    ncoef = int(arg("--coef-boot", "200"))
    cache = arg("--cache")
    t_start = time.time()
    D, rows, meta = load_arrays()
    excl = [{"issue": r["issue"], "reason": r["excluded"]} for r in rows if r["excluded"]]
    print("数据：%d 期（%s–%s），排除 %d 期" % (meta["count"], meta["first"], meta["last"], len(excl)))

    results = None
    if cache and pathlib.Path(cache).exists():
        c = pickle.load(open(cache, "rb"))
        if c.get("fingerprint") == meta["fingerprint"] and c.get("n_ok") == int(D["ok"].sum()) and c.get("last") == meta["last"]:
            results = c["results"]
            print("用缓存的训练结果：", cache)
    if results is None:
        tasks = sorted([(fam, Y) for Y in ENTRY_YEARS for fam in TASK_FAMILIES], key=lambda t: -COST.get(t[0], 1))
        results = {}
        with ProcessPoolExecutor(max_workers=workers, initializer=_init, initargs=(D,)) as ex:
            futs = {ex.submit(run_task, fam, Y): (fam, Y) for fam, Y in tasks}
            done = 0
            for fu in as_completed(futs):
                key = futs[fu]
                results[key] = fu.result()
                done += 1
                if done % 20 == 0 or done == len(tasks):
                    print("  训练进度 %d/%d（%.0f 秒）" % (done, len(tasks), time.time() - t_start), flush=True)
        if cache:
            pickle.dump({"fingerprint": meta["fingerprint"], "n_ok": int(D["ok"].sum()), "last": meta["last"], "results": results},
                        open(cache, "wb"))

    # ---- 样本外预测拼起来（2010–2026）
    ok, yrs = D["ok"], D["years"]
    pos_idx = np.where(ok & (yrs >= TEST_YEARS[0]) & (yrs <= TEST_YEARS[-1]))[0]
    where = {int(i): k for k, i in enumerate(pos_idx)}
    preds = {}
    for fam in TASK_FAMILIES:
        p = np.full(len(pos_idx), np.nan)
        for Y in TEST_YEARS:
            r = results[(fam, Y)]
            for i, v in zip(r["test_idx"], r["pred"]):
                p[where[i]] = v
        assert not np.isnan(p).any(), fam
        preds[fam] = p
    # 基准 B0：上一训练年份的平均 y；B0'：训练期全部 y 的平均
    p0 = np.full(len(pos_idx), np.nan)
    p0m = np.full(len(pos_idx), np.nan)
    b0_levels = {}
    for Y in ENTRY_YEARS:
        tr = ok & (yrs < Y)
        last = int(yrs[tr].max())
        lvl = float(D["y"][tr & (yrs == last)].mean())
        b0_levels[Y] = {"level_last_year": lvl, "train_mean": float(D["y"][tr].mean())}
        if Y in TEST_YEARS:
            m = np.array([yrs[i] == Y for i in pos_idx])
            p0[m] = lvl
            p0m[m] = float(D["y"][tr].mean())
    preds["b0"] = p0
    preds["b0_mean"] = p0m

    # ---- 指标
    BI = boot_matrix(yrs[pos_idx], nboot)
    metrics = {}
    for fam in MODEL_ORDER:
        metrics[fam] = evaluate(preds[fam], D, pos_idx, p0, BI)
        metrics[fam]["label"] = LABEL[fam]
        pm = metrics[fam]["pooled"]
        lf = metrics[fam]["lift"]
        print("  %-11s R2=%7.4f vsB0=%7.4f within=%7.4f MAE=%.4f RMSE=%.4f rho=%s rho_in=%s slope=%s lift=%s %s" % (
            fam, pm["r2"], pm["r2_vs_b0"], pm["r2_within"], pm["mae"], pm["rmse"], pm["spearman_pooled"],
            pm["spearman_within_mean"], metrics[fam]["calibration"]["slope_pooled"],
            lf["low_vs_all"]["est"] if lf else None, lf["low_vs_all"]["ci"] if lf else None), flush=True)
    # ---- 系数稳定性
    for fam in ["v1"] + LOGLIN:
        metrics[fam]["stability_front"] = stability({Y: results[(fam, Y)]["beta"] for Y in ENTRY_YEARS})
    # ---- 冠军（事先定好的规则）
    cand_table = []
    for fam in CANDIDATES:
        pm = metrics[fam]
        rho = pm["pooled"]["spearman_within_mean"]
        sl = pm["calibration"]["slope_pooled"]
        lci = pm["lift"]["low_vs_all"]["ci"] if pm["lift"] else None
        qual = (sl is not None and sl > 0) and (lci is not None and lci[1] < 1.0)
        cand_table.append({"family": fam, "spearman_within_mean": rho, "slope_pooled": sl, "low_vs_all_ci": lci, "qualifies": bool(qual)})
    qualified = [c for c in cand_table if c["qualifies"]]
    if qualified:
        champ = max(qualified, key=lambda c: c["spearman_within_mean"])["family"]
        flag = "通过（校准斜率 > 0，最冷门四分之一的注数比 95% 区间整体低于 1）"
    else:
        champ = max(cand_table, key=lambda c: c["spearman_within_mean"] if c["spearman_within_mean"] is not None else -9)["family"]
        flag = "未证明有效"
    print("冠军：", champ, flag)
    best_tree = max(TREES, key=lambda f: metrics[f]["pooled"]["spearman_within_mean"])

    # ---- 导出参数
    entries = {fam: {Y: make_entry(fam, results[(fam, Y)]) for Y in ENTRY_YEARS} for fam in ["v1"] + LOGLIN}
    now = dt.datetime.now(CN).isoformat(timespec="seconds")
    data_info = {"draws_file": "v2/data/draws_full.json", "fingerprint": meta["fingerprint"], "generated_at": meta["generated_at"],
                 "count": meta["count"], "first": meta["first"], "last": meta["last"], "last_date": meta["last_date"],
                 "excluded": len(excl)}
    wf = {
        "schema": 1, "generated_at": now, "data": data_info,
        "champion": {"family": EXPORT_NAME[champ], "status": flag, "rule": "对数线性族（Ridge/ElasticNet/Poisson/负二项，含用 4+1 奖级训练的 Ridge）里，"
                     "样本外'年内 Spearman 平均'最高者；要求校准斜率 > 0 且最冷门四分之一的注数比 95% 区间整体低于 1"},
        "score_formula": "score = intercept + level_last_year + sum(front[n-1] for n in f) + sum(back[n-1] for n in b) + sum(pattern[k] * feature_k)",
        "score_meaning": "score ≈ 这注号码若开出，二等奖实际注数 / 纯随机选号时的期望注数 的对数（y 尺度）。"
                         "网页上只该用相对值：exp(score - 同一批随机组合的中位数) = 相对热度倍数；它不是买这注的人数。",
        "level_note": "level_last_year 是 y 尺度上最后一个训练年份的水平（该年 y 的均值减去组合部分的均值）；"
                      "Poisson/负二项另给 glm_level_last_year（模型自己的对数均值尺度），只作参考，评估用的是 level_last_year。",
        "features_note": {
            "front/back": "前区 1–35、后区 1–12 的系数（已去均值，常数并进 intercept）",
            "ap5": "仅旧版 v1-recipe 用：5 个号的 4 个差全部相等且 >= 2",
            "definitions": "见 pipeline/py/crowd_features.py；热号 = 最近 30 期出现次数前 12（并列先比最近一次出现，再比号码小）",
        },
        "entries": [entries[champ][Y] for Y in ENTRY_YEARS] + [entries["v1"][Y] for Y in ENTRY_YEARS],
    }
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    (MODELS_DIR / "crowd_wf.json").write_text(json.dumps(wf, ensure_ascii=False, indent=1), encoding="utf-8")

    # ---- 测试向量
    vecs, hot_tests = build_testvec(entries[champ], rows)
    tv = {"schema": 1, "generated_at": now, "data_fingerprint": meta["fingerprint"],
          "note": "每条：用 model_version 那条参数，按 crowd_features.py 的定义算 features，再按 crowd_wf.json 的 score_formula 算 score。"
                  "hot 是算 hot_n 用的热号集合（已经给好）；hot_set_tests 单独核对热号集合怎么算。",
          "vectors": vecs, "hot_set_tests": hot_tests}
    (MODELS_DIR / "crowd_testvec.json").write_text(json.dumps(tv, ensure_ascii=False, indent=1), encoding="utf-8")
    # 自检：导出的参数算出的分数 = 评估时的预测（四舍五入误差以内）
    maxdiff = {}
    for fam in ["v1", champ]:
        md = 0.0
        for Y in TEST_YEARS:
            r = results[(fam, Y)]
            e = entries[fam][Y]
            for i, pv in zip(r["test_idx"][:40], r["pred"][:40]):
                row = rows[i]
                feats = row["v1pat"] if fam == "v1" else row["pat"]
                md = max(md, abs(entry_score(e, feats, row["f"], row["b"]) - pv))
        maxdiff[fam] = md
    print("导出参数复算误差：", maxdiff)

    # ---- 冠军系数的自助法区间（2027 条目的超参数，全部数据）
    h27 = {k: v for k, v in results[(champ, LIVE_YEAR)]["hyper"].items() if k not in ("nb_alpha", "stage2_k")}
    boots = []
    if ncoef > 0:
        with ProcessPoolExecutor(max_workers=workers, initializer=_init, initargs=(D,)) as ex:
            futs = [ex.submit(run_boot, champ, h27, 1000 + s) for s in range(ncoef)]
            boots = [fu.result() for fu in futs]
    boots = np.array(boots)

    # ---- 随机组合的分数分布（2027 条目，真实的上一期和热号）
    e27 = entries[champ][LIVE_YEAR]
    prev = rows[-1]
    hot27 = cf.hot_set([(r["i"], r["f"]) for r in rows[-cf.HOT_WINDOW:]])
    rng = np.random.default_rng(11)
    rs = []
    for _ in range(20000):
        f = sorted((rng.choice(35, 5, replace=False) + 1).tolist())
        b = sorted((rng.choice(12, 2, replace=False) + 1).tolist())
        rs.append(entry_score(e27, cf.pattern_features(f, b, prev["f"], prev["b"], hot27), f, b))
    rs = np.array(rs)
    med = float(np.median(rs))
    examples = []
    for f, b, note in (([1, 2, 3, 4, 5], [1, 2], "1 2 3 4 5 + 1 2"), ([5, 10, 15, 20, 25], [5, 10], "等差 5"),
                       ([1, 8, 15, 22, 29], [3, 9], "投注单同一列"), ([6, 8, 16, 18, 28], [6, 8], "多个 6、8"),
                       (prev["f"], prev["b"], "照抄上一期"), ([3, 14, 23, 32, 35], [2, 11], "含 32–35 大号"),
                       ([11, 17, 24, 29, 33], [4, 12], "普通组合")):
        sc = entry_score(e27, cf.pattern_features(f, b, prev["f"], prev["b"], hot27), f, b)
        examples.append({"f": list(f), "b": list(b), "note": note, "score": fnum(sc), "relative_index": fnum(math.exp(sc - med), 3),
                         "random_percentile": fnum(100.0 * np.mean(rs < sc), 1)})
    random_dist = {"n": len(rs), "median_score": fnum(med),
                   "relative_index_percentiles": {str(p): fnum(math.exp(np.percentile(rs, p) - med), 3) for p in (1, 5, 10, 25, 50, 75, 90, 95, 99)},
                   "examples": examples, "prev_issue": prev["issue"], "hot": hot27}

    # ---- v1 原样复算
    v1r = v1_recompute(D, rows)
    print("v1 样本内 R²：", v1r)

    # ---- 评估文件
    hyper_by_year = {fam: {str(Y): results[(fam, Y)].get("hyper") for Y in ENTRY_YEARS} for fam in TASK_FAMILIES}
    cv_by_year = {fam: {str(Y): {k: results[(fam, Y)]["cv"][k] for k in ("folds", "best_mse", "n_val")}
                        for Y in ENTRY_YEARS} for fam in TASK_FAMILIES if fam != "v1"}
    oos = {"issues": [D["issues"][i] for i in pos_idx], "y": [fnum(v, 5) for v in D["y"][pos_idx]],
           "pred_champion": [fnum(v, 5) for v in preds[champ]], "pred_v1": [fnum(v, 5) for v in preds["v1"]],
           "pred_b0": [fnum(v, 5) for v in p0]}
    coef_boot = None
    if len(boots):
        coef_boot = {"n_boot": int(len(boots)), "hyper": h27, "front": [ci(boots[:, k]) for k in range(35)],
                     "back": [ci(boots[:, 35 + k]) for k in range(12)],
                     "pattern": {k: ci(boots[:, 47 + j]) for j, k in enumerate(cf.PATTERNS)},
                     "pattern_sd": {k: fnum(np.std(boots[:, 47 + j])) for j, k in enumerate(cf.PATTERNS)}}
    ev = {
        "schema": 1, "generated_at": now, "run_seconds": None, "data": data_info, "excluded_draws": excl,
        "protocol": {
            "test_years": TEST_YEARS, "live_year": LIVE_YEAR,
            "train": "日期 < Y-01-01 的全部可用期", "tuning": "训练集最后两年依次当验证年（只用之前的数据训练），准则 = 年内去均值后的均方误差",
            "level": "年份固定效应在训练数据里估；预测 Y 年用 Y-1 年的水平", "standardize": "只用训练数据的均值和标准差",
            "target": "y = log((二等奖注数 + 0.5) / E2)，E2 = 销售额/2 × P(5+1)",
            "alt_target": "ridge_alt4：先用含 4+1 的奖级（2007 年版五等奖、2014 年版四等奖[4+1 与 3+2]、2019 年版五等奖、2026 年版四等奖）"
                          "的 log((注数+0.5)/期望注数) 训练 Ridge，再在训练数据上用一个系数换算到 y；评估一律对 y。",
            "bootstrap": "%d 次，按年份分层（年内重抽样期）" % nboot,
            "quartiles": "每个测试年份内部，按预测值把该年的期分成四等份；lowest = 预测最冷门的 25%",
        },
        "grids": GRIDS, "candidates": CANDIDATES,
        "champion": {"family": champ, "export_name": EXPORT_NAME[champ], "status": flag, "table": cand_table},
        "best_tree": best_tree,
        "models": metrics, "hyper_by_year": hyper_by_year, "inner_cv": cv_by_year,
        "v1_insample": v1r, "export_check_max_abs_diff": maxdiff,
        "coef_bootstrap_champion_2027": coef_boot, "random_combos_champion_2027": random_dist,
        "b0_levels": {str(k): v for k, v in b0_levels.items()},
        "oos_predictions": oos,
    }
    ev["run_seconds"] = round(time.time() - t_start, 1)
    (MODELS_DIR / "crowd_eval.json").write_text(json.dumps(ev, ensure_ascii=False, indent=1), encoding="utf-8")

    import crowd_report
    crowd_report.write_report(ev, wf, REPORT_PATH)
    print("写出：", MODELS_DIR / "crowd_wf.json", MODELS_DIR / "crowd_eval.json", MODELS_DIR / "crowd_testvec.json", REPORT_PATH)
    print("用时 %.0f 秒" % (time.time() - t_start))


if __name__ == "__main__":
    main()
