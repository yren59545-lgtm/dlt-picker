"""撞号模型年度重训（GitHub Actions 每小时跑一次 --check；需要时才真正训练）。

规则（和回测时逐年 walk-forward 的做法完全一样）：
  给第 Y 年用的模型，只用 Y 年 1 月 1 日之前的开奖训练；同一套特征、同一个超参数网格、
  同样用最后两个训练年份做验证选超参数（crowd_study.run_task）。
什么时候训练：
  下一期（按周一、三、六推算，跳过 calendar.json 里的休市段）落在 Y 年，
  而 crowd_wf.json 里 Y 年的正式模型或对照用的旧版做法，还没用"Y 年之前的最后一期"训练过。
  Y 年之前最后一期的浮动奖还没公布时（二等奖注数是训练目标）先等，不训练；
  这段时间 run.mjs 会暂停冻结并报警。那一期的奖级如果是"待确认"（来源对不上），不再等，跳过它训练，
  并在模型里记下 data_through（训练时数据截止到哪一期）。
用法：
  python pipeline/py/crowd_retrain.py --check        没事就退出
  python pipeline/py/crowd_retrain.py --year 2027    强制重训某一年（只用于测试）
"""
from __future__ import annotations

import datetime as dt
import json
import os
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import crowd_study as cs  # noqa: E402

DATA = pathlib.Path(os.environ["DLT_DATA_DIR"]) if os.environ.get("DLT_DATA_DIR") else cs.ROOT / "v2" / "data"
WF = DATA / "models" / "crowd_wf.json"
TV = DATA / "models" / "crowd_testvec.json"
CN = dt.timezone(dt.timedelta(hours=8))
INTERNAL = {v: k for k, v in cs.EXPORT_NAME.items()}  # "ridge-alt4" -> "ridge_alt4"，"v1-recipe" -> "v1"


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def next_draw_date(last_date, closed):
    d = dt.date.fromisoformat(last_date)
    while True:
        d += dt.timedelta(days=1)
        if d.weekday() not in (0, 2, 5):
            continue
        iso = d.isoformat()
        if any(a <= iso <= b for a, b in closed):
            continue
        return iso


def log(rec, changed):
    rec = {"time": dt.datetime.now(CN).isoformat(timespec="seconds"), "step": "crowd_retrain", **rec}
    print("RESULT_JSON:", json.dumps(rec, ensure_ascii=False))
    if changed:
        with open(DATA / "runs.jsonl", "a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as fh:
            fh.write("changed=%s\n" % ("true" if changed else "false"))


def main():
    full = json.loads((DATA / "draws_full.json").read_text(encoding="utf-8"))
    draws = sorted(full["draws"], key=lambda d: d["issue"])
    cal_path = DATA / "calendar.json"
    closed = json.loads(cal_path.read_text(encoding="utf-8")).get("closed", []) if cal_path.exists() else []
    nxt = next_draw_date(draws[-1]["date"], closed)
    force = arg("--year")
    Y = int(force or nxt[:4])
    before = [d for d in draws if d["date"] < "%d-01-01" % Y]
    if not before:
        log({"year": Y, "status": "没有可用的训练数据"}, False)
        return
    last_before = before[-1]
    wf = json.loads(WF.read_text(encoding="utf-8"))
    champ = wf["champion"]["family"]
    need = []
    for fam in (champ, "v1-recipe"):
        e = next((x for x in wf["entries"] if x["family"] == fam and x["test_year"] == Y), None)
        thr = (e.get("data_through") or e["trained_through"])["issue"] if e else None
        if force or thr != last_before["issue"]:
            need.append(fam)
    if not need:
        log({"year": Y, "status": "不用重训", "data_through": last_before["issue"]}, False)
        return
    tiers_state = (last_before.get("check") or {}).get("tiers")
    if tiers_state == "待公布" and not force:
        log({"year": Y, "status": "等待 %s 期浮动奖公布后再重训" % last_before["issue"], "families": need}, False)
        return

    D, rows, meta = cs.load_arrays()
    cs._init(D)
    now = dt.datetime.now(CN).isoformat(timespec="seconds")
    done = []
    for fam in need:
        internal = INTERNAL[fam]
        r = cs.run_task(internal, Y)
        e = cs.make_entry(internal, r)
        e["data_through"] = {"issue": last_before["issue"], "date": last_before["date"]}
        e["retrained_at"] = now
        e["data_fingerprint"] = meta["fingerprint"]
        k = next((i for i, x in enumerate(wf["entries"]) if x["family"] == fam and x["test_year"] == Y), None)
        if k is None:
            wf["entries"].append(e)
        else:
            wf["entries"][k] = e
        done.append({"family": fam, "version": e["version"], "trained_through": e["trained_through"]["issue"],
                     "n_train": e["n_train"], "hyper": e["hyper"], "seconds": round(r["seconds"], 1)})
    wf["entries"].sort(key=lambda x: (x["family"] != champ, x["test_year"]))
    wf.setdefault("retrains", []).append({"at": now, "year": Y, "data_through": last_before["issue"],
                                          "data_fingerprint": meta["fingerprint"], "models": done})
    tmp = WF.with_suffix(".tmp")
    tmp.write_text(json.dumps(wf, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(WF)

    # 测试向量跟着更新（网页和 Node 端的打分要和这里逐条一致）
    by_year = {x["test_year"]: x for x in wf["entries"] if x["family"] == champ}
    if cs.LIVE_YEAR in by_year and 2026 in by_year:
        vecs, hot_tests = cs.build_testvec(by_year, rows)
        tv = {"schema": 1, "generated_at": now, "data_fingerprint": meta["fingerprint"],
              "note": "每条：用 model_version 那条参数，按 crowd_features.py 的定义算 features，再按 crowd_wf.json 的 score_formula 算 score。"
                      "hot 是算 hot_n 用的热号集合（已经给好）；hot_set_tests 单独核对热号集合怎么算。",
              "vectors": vecs, "hot_set_tests": hot_tests}
        TV.write_text(json.dumps(tv, ensure_ascii=False, indent=1), encoding="utf-8")
    log({"year": Y, "status": "已重训", "data_through": last_before["issue"], "models": done}, True)


if __name__ == "__main__":
    main()
