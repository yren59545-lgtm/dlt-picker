"""查看数据库里指定期的记录，以及网易与采用值的奖池/销售额差多少。用法：python inspect_db.py 20102 20103 ..."""
import json, pathlib, sys
sys.stdout.reconfigure(encoding="utf-8")
ROOT = pathlib.Path(__file__).resolve().parents[2]
db = json.loads((ROOT / "v2" / "data" / "draws_full.json").read_text(encoding="utf-8"))
M = {d["issue"]: d for d in db["draws"]}
n163 = {}
p = ROOT / "pipeline" / "data" / "src163.jsonl"
for line in p.read_text(encoding="utf-8").splitlines():
    r = json.loads(line)
    if r.get("ok"):
        n163[r["issue"]] = r
for iss in sys.argv[1:]:
    d = M[iss]
    print(iss, d["date"], d["f"], d["b"], "sales", d["sales"], "pool", d["pool"], d["check"])
    print("   tiers", d["tiers"], "addon", d["addon"])
    print("   notes", d["notes"])
    if iss in n163:
        x = n163[iss]
        print("   163:", x.get("sales_yi"), x.get("pool_yi"), x.get("base"), x.get("addon"))
diffs = []
for iss, x in n163.items():
    d = M.get(iss)
    if d and x.get("sales_yi") is not None:
        diffs.append((iss, round(d["sales"] / 1e8 - x["sales_yi"], 4), round(d["pool"] / 1e8 - x["pool_yi"], 4)))
print("网易 vs 采用值（亿元）差：前 8 个", diffs[:8])
print("销售额差的范围", min(x[1] for x in diffs), max(x[1] for x in diffs), "奖池差的范围", min(x[2] for x in diffs), max(x[2] for x in diffs))
