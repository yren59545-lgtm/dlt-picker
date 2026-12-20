"""撞号模型的各个模型族（都带"年份固定效应"）。

约定：
  X     原始特征矩阵（35 个前区哑变量 + 12 个后区哑变量 + 16 个形状特征），不标准化
  y     主目标 log((二等奖注数+0.5)/E2)
  years 每行的年份
所有模型都返回 beta（原始尺度系数，长度 = X 的列数）和 levels（每个训练年份在 y 尺度上的水平）：
  levels[t] = mean_t(y) - mean_t(组合部分预测)
预测年份 Y 时用最后一个训练年份的水平：pred = levels[Y-1] + 组合部分。
标准化（均值、标准差）只用训练数据。
"""
from __future__ import annotations

import numpy as np
from scipy.optimize import minimize_scalar
from scipy.special import gammaln


class Std:
    """只用训练数据算均值和标准差；方差为 0 的列（训练期里从没出现过）标准差记 1，标准化后整列是 0"""

    def __init__(self, X):
        self.m = X.mean(0)
        s = X.std(0)
        self.const = s < 1e-12
        s = s.copy()
        s[self.const] = 1.0
        self.s = s

    def z(self, X):
        Z = (X - self.m) / self.s
        Z[:, self.const] = 0.0
        return Z


def year_index(years):
    uniq = np.array(sorted(set(years.tolist())))
    return uniq, np.searchsorted(uniq, years)


def group_means(M, idx, k):
    M2 = M if M.ndim == 2 else M[:, None]
    sums = np.zeros((k, M2.shape[1]))
    np.add.at(sums, idx, M2)
    cnt = np.bincount(idx, minlength=k).astype(float)
    out = sums / cnt[:, None]
    return out if M.ndim == 2 else out[:, 0]


def demean(M, idx, k):
    return M - group_means(M, idx, k)[idx]


def y_levels(X, y, years, comb_pred):
    """y 尺度上每个年份的水平 = 该年 y 的均值 - 该年组合部分预测的均值"""
    uniq, idx = year_index(years)
    gy = group_means(y, idx, len(uniq))
    gp = group_means(comb_pred, idx, len(uniq))
    return {int(t): float(gy[k] - gp[k]) for k, t in enumerate(uniq)}


# ------------------------------------------------------------------ 线性：Ridge / ElasticNet

def fit_ridge_fe(X, y, years, alpha):
    """Ridge + 不惩罚的年份固定效应（等价于先按年去均值再做 Ridge）。目标：||y - Xb||^2 + alpha*||b_std||^2"""
    st = Std(X)
    Z = st.z(X)
    uniq, idx = year_index(years)
    Zd = demean(Z, idx, len(uniq))
    yd = demean(y, idx, len(uniq))
    p = Z.shape[1]
    bz = np.linalg.solve(Zd.T @ Zd + alpha * np.eye(p), Zd.T @ yd)
    beta = bz / st.s
    beta[st.const] = 0.0
    return {"beta": beta, "levels": y_levels(X, y, years, X @ beta)}


def enet_path_fe(X, y, years, l1_ratio, alphas):
    """ElasticNet（sklearn 记法：1/(2n)||y-Xb||^2 + a*r*|b|_1 + a*(1-r)/2*||b||^2，标准化尺度）+ 年份固定效应。
    一次算一串 alpha，返回和输入 alphas 同顺序的模型列表。"""
    from sklearn.linear_model import enet_path
    st = Std(X)
    Z = st.z(X)
    uniq, idx = year_index(years)
    Zd = demean(Z, idx, len(uniq))
    yd = demean(y, idx, len(uniq))
    order = np.argsort(-np.asarray(alphas, float))  # 从大到小算（热启动），再按输入顺序放回
    al = np.asarray(alphas, float)[order]
    _, coefs, _ = enet_path(Zd, yd, l1_ratio=l1_ratio, alphas=al, max_iter=50000, tol=1e-8)
    out = [None] * len(al)
    for j, k in enumerate(order):
        beta = coefs[:, j] / st.s
        beta[st.const] = 0.0
        out[k] = {"beta": beta, "levels": y_levels(X, y, years, X @ beta)}
    return out


# ------------------------------------------------------------------ 计数：Poisson / 负二项（offset = log E2）

def _nb_ll(n, mu, a):
    r = 1.0 / a
    return np.sum(gammaln(n + r) - gammaln(r) - gammaln(n + 1) + r * np.log(r / (r + mu)) + n * np.log(mu / (r + mu)))


def _pois_ll(n, mu):
    return np.sum(n * np.log(mu) - mu - gammaln(n + 1))


def _irls(M, n, off, pen, family, a, theta0, max_iter=200):
    """带二次惩罚的 IRLS（Fisher scoring），对数连接。pen = 每个参数的惩罚系数（年份哑变量为 0）。"""
    theta = theta0.copy()

    def obj(th):
        mu = np.exp(off + M @ th)
        ll = _pois_ll(n, mu) if family == "poisson" else _nb_ll(n, mu, a)
        return -ll + 0.5 * np.sum(pen * th * th)

    cur = obj(theta)
    for _ in range(max_iter):
        eta = off + M @ theta
        mu = np.exp(eta)
        w = mu if family == "poisson" else mu / (1.0 + a * mu)
        zt = (eta - off) + (n - mu) / mu
        H = M.T @ (w[:, None] * M) + np.diag(pen)
        new = np.linalg.solve(H, M.T @ (w * zt))
        step = new - theta
        t = 1.0
        val = obj(theta + step)
        while val > cur + 1e-10 * abs(cur) and t > 1e-6:  # 步长减半，保证目标函数下降
            t *= 0.5
            val = obj(theta + t * step)
        theta = theta + t * step
        done = abs(cur - val) < 1e-10 * (abs(cur) + 1.0) and np.max(np.abs(t * step)) < 1e-7
        cur = val
        if done:
            break
    return theta, cur


def fit_glm_fe(X, n, E, y, years, lam, family):
    """Poisson 或负二项（NB2：Var = mu + a*mu^2）回归，offset = log E2，年份哑变量不惩罚，
    其余（标准化后的）系数加 0.5*lam*||b||^2 惩罚。负二项的 a 在训练数据上用最大似然估计（和系数交替迭代）。"""
    st = Std(X)
    Z = st.z(X)
    uniq, idx = year_index(years)
    T = len(uniq)
    D = np.zeros((len(n), T))
    D[np.arange(len(n)), idx] = 1.0
    M = np.hstack([Z, D])
    p = Z.shape[1]
    off = np.log(E)
    pen = np.r_[np.full(p, float(lam)), np.zeros(T)]
    theta = np.zeros(p + T)
    sn = np.bincount(idx, weights=n, minlength=T)
    sE = np.bincount(idx, weights=E, minlength=T)
    theta[p:] = np.log((sn + 0.5) / sE)
    a = None
    if family == "poisson":
        theta, _ = _irls(M, n, off, pen, "poisson", None, theta)
    else:
        theta, _ = _irls(M, n, off, pen, "poisson", None, theta)  # 先用 Poisson 起步
        mu = np.exp(off + M @ theta)
        a = max(1e-4, float(np.mean(((n - mu) ** 2 - mu) / mu ** 2)))
        for _ in range(50):
            theta, _ = _irls(M, n, off, pen, "negbin", a, theta)
            mu = np.exp(off + M @ theta)
            res = minimize_scalar(lambda la: -_nb_ll(n, mu, np.exp(la)), bounds=(np.log(1e-6), np.log(20.0)),
                                  method="bounded", options={"xatol": 1e-7})
            a_new = float(np.exp(res.x))
            if abs(np.log(a_new) - np.log(a)) < 1e-5:
                a = a_new
                break
            a = a_new
        theta, _ = _irls(M, n, off, pen, "negbin", a, theta)
    beta = theta[:p] / st.s
    beta[st.const] = 0.0
    glm_levels = {int(t): float(theta[p + k] - st.m @ beta) for k, t in enumerate(uniq)}
    return {"beta": beta, "levels": y_levels(X, y, years, X @ beta), "glm_levels": glm_levels, "nb_alpha": a}


# ------------------------------------------------------------------ 备选目标：含"4+1"的奖级

def fit_ridge_alt(X, y, y_alt, years, alpha):
    """第一步：Ridge-FE 拟合备选目标 y_alt（四等/五等奖那一级的注数比）；
    第二步：在训练数据上按年去均值，用 OLS 把第一步的组合分数换算到主目标 y 的尺度（只乘一个系数 k）。"""
    m1 = fit_ridge_fe(X, y_alt, years, alpha)
    s = X @ m1["beta"]
    uniq, idx = year_index(years)
    sd = demean(s, idx, len(uniq))
    yd = demean(y, idx, len(uniq))
    k = float(sd @ yd / (sd @ sd)) if sd @ sd > 0 else 0.0
    beta = k * m1["beta"]
    return {"beta": beta, "levels": y_levels(X, y, years, X @ beta), "stage2_k": k}


# ------------------------------------------------------------------ 旧版 v1 的做法（B1）

def fit_v1_recipe(Xv1, y_v1, years, lam=1.0):
    """完全照 04_fit_crowd.py：原始特征（不标准化）+ 年份哑变量，没有截距，全部系数一起 Ridge(lam=1)。
    目标 y_v1 = log((二等奖注数+0.5)/(销售额/1e8))。返回特征系数和每个年份哑变量的系数（都在 y_v1 尺度）。"""
    uniq, idx = year_index(years)
    T = len(uniq)
    D = np.zeros((len(y_v1), T))
    D[np.arange(len(y_v1)), idx] = 1.0
    M = np.hstack([Xv1, D])
    coef = np.linalg.solve(M.T @ M + lam * np.eye(M.shape[1]), M.T @ y_v1)
    pred = M @ coef
    return {"beta": coef[:Xv1.shape[1]], "year_coef": {int(t): float(coef[Xv1.shape[1] + k]) for k, t in enumerate(uniq)},
            "insample_pred": pred}


# ------------------------------------------------------------------ 树模型（只能报告，不能导出到网页）

def make_tree(kind, h, seed=0, n_jobs=2):
    if kind == "rf":
        from sklearn.ensemble import RandomForestRegressor
        return RandomForestRegressor(n_estimators=300, max_depth=h["max_depth"], min_samples_leaf=h["min_samples_leaf"],
                                     max_features=0.33, n_jobs=n_jobs, random_state=seed)
    if kind == "hgb":
        from sklearn.ensemble import HistGradientBoostingRegressor
        return HistGradientBoostingRegressor(learning_rate=0.05, max_iter=h["max_iter"], max_leaf_nodes=h["max_leaf_nodes"],
                                             min_samples_leaf=40, l2_regularization=1.0, early_stopping=False, random_state=seed)
    if kind == "lgbm":
        import lightgbm as lgb
        return lgb.LGBMRegressor(learning_rate=0.03, n_estimators=h["n_estimators"], num_leaves=h["num_leaves"],
                                 min_child_samples=40, subsample=0.8, subsample_freq=1, colsample_bytree=0.8,
                                 reg_lambda=1.0, random_state=seed, n_jobs=n_jobs, verbose=-1)
    if kind == "xgb":
        import xgboost as xgb
        return xgb.XGBRegressor(learning_rate=0.03, n_estimators=h["n_estimators"], max_depth=h["max_depth"],
                                min_child_weight=40, subsample=0.8, colsample_bytree=0.8, reg_lambda=1.0,
                                random_state=seed, n_jobs=n_jobs, tree_method="hist")
    if kind == "cat":
        from catboost import CatBoostRegressor
        return CatBoostRegressor(learning_rate=0.03, iterations=h["iterations"], depth=h["depth"], l2_leaf_reg=3.0,
                                 random_seed=seed, verbose=0, thread_count=n_jobs, allow_writing_files=False)
    raise KeyError(kind)


def fit_tree_fe(kind, h, X, y, years, seed=0, n_jobs=2):
    """树模型拟合"按年去均值"的 y（相当于年份固定效应），水平用同一公式算。"""
    uniq, idx = year_index(years)
    yd = demean(y, idx, len(uniq))
    mdl = make_tree(kind, h, seed, n_jobs)
    mdl.fit(X, yd)
    comb = mdl.predict(X)
    return {"model": mdl, "levels": y_levels(X, y, years, comb)}


def predict(model, X, level_year):
    if "model" in model:
        comb = model["model"].predict(X)
    else:
        comb = X @ model["beta"]
    return model["levels"][level_year] + comb
