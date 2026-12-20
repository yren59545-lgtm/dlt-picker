"""网易彩票单期页回填（2020 年起才有页面）：每期一个普通请求，间隔 1.2 秒。
原始网页压缩存进 pipeline/cache/163/（只在本机，不进仓库），解析结果存进 pipeline/data/src163.jsonl。
已有当前版本解析结果的期不再请求；本机有原始网页的期直接重新解析，不再请求。可以断点续跑。

用法：python pipeline/py/backfill_163.py [--selftest <已保存的网页>] [--only 20102,20103] [--refetch]
"""
import gzip
import json
import pathlib
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")
HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import sources  # noqa: E402

OUT = ROOT / "pipeline" / "data" / "src163.jsonl"
RAW = ROOT / "pipeline" / "cache" / "163"
PARSER = 2


def load_done():
    done = {}
    if OUT.exists():
        for line in OUT.read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line)
                done[r["issue"]] = r
    return done


def complete(r):
    return bool(r) and r.get("ok") and r.get("parser") == PARSER


def main():
    if "--selftest" in sys.argv:
        page = pathlib.Path(sys.argv[sys.argv.index("--selftest") + 1]).read_text(encoding="utf-8")
        print(json.dumps(sources.parse_163(page, "26140"), ensure_ascii=False))
        return
    RAW.mkdir(parents=True, exist_ok=True)
    cache = sorted((ROOT / "pipeline" / "cache").glob("dlt_asc_*.txt"))[-1]
    issues = [r["issue"] for r in sources.parse_17500_full(cache.read_text(encoding="utf-8")) if r["issue"] >= "20001"]
    if "--only" in sys.argv:
        issues = sys.argv[sys.argv.index("--only") + 1].split(",")
    done = load_done()
    todo = [i for i in issues if not complete(done.get(i)) or "--only" in sys.argv]
    print("要处理 %d 期（已完成 %d 期）" % (len(todo), sum(1 for i in issues if complete(done.get(i)))), flush=True)
    with open(OUT, "a", encoding="utf-8") as f:
        for k, iss in enumerate(todo):
            rawf = RAW / ("%s.html.gz" % iss)
            fetched = False
            try:
                if rawf.exists() and "--refetch" not in sys.argv:
                    text = gzip.decompress(rawf.read_bytes()).decode("utf-8")
                    meta = json.loads((RAW / ("%s.meta.json" % iss)).read_text(encoding="utf-8"))
                else:
                    text, meta = sources.fetch(sources.URL_163.format(issue=iss), sources.UA_163, timeout=30, retries=2, pause=5)
                    rawf.write_bytes(gzip.compress(text.encode("utf-8")))
                    (RAW / ("%s.meta.json" % iss)).write_text(json.dumps(meta), encoding="utf-8")
                    fetched = True
                r = sources.parse_163(text, iss)
                rec = dict(r or {"issue": iss}, fetched_at=meta["fetched_at"], sha256=meta["sha256"], ok=bool(r), parser=PARSER)
            except sources.FetchError as e:
                rec = {"issue": iss, "ok": False, "error": str(e)[:200], "fetched_at": sources.iso_now(), "parser": PARSER}
                fetched = True
            f.write(json.dumps(rec, ensure_ascii=False) + "\n"); f.flush()
            if k % 50 == 0:
                print(k, iss, rec.get("ok"), rec.get("rows_ok"), flush=True)
            if fetched:
                time.sleep(1.2)
    print("完成", flush=True)


main()
