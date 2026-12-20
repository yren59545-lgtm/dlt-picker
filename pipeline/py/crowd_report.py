"""撞号模型报告（中文）。由 crowd_study.py 调用。"""
from __future__ import annotations

import pathlib


def write_report(ev, wf, path):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("# 撞号模型报告\n\n（生成中）\n", encoding="utf-8")
