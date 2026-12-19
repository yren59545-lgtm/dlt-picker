"""GitHub Actions 每小时跑一次：抓新开奖，核对后追加进 data/crowd_model_embed.json，并重新生成 index.html。

1. 从 500 彩票网的历史页抓最近 30 期（datachart.500.com/dlt/history/history.shtml）；
   2026-12-20 起不再用 /dlt/history/newinc/history.php —— 该站 robots.txt 写了 Disallow: /*/newinc/。
   连不上或抓到的太少时，手上最新一期还不到 4 天就只记警告、正常退出，下个小时再试；
   超过 4 天还这样才算失败（GitHub 会给账号发邮件）；
2. 已有数据里在来源页上也有的那些期（至少 10 期）逐期核对，对不上就停下，什么都不改；
3. 新开奖检查期号连续、日期是周一/三/六且不晚于今天（北京时间）、号码范围；
4. 再去网易彩票核对：号码不一致就停下；网易打不开只记一笔，不算失败；
5. 只追加开奖号（不重新拟合模型，否则已给出的每期号码会变），重新生成 index.html。
在 GitHub Actions 里会给后面的步骤写 changed=true/false：只有真加了新开奖才提交、发布。

用法：python scripts/update.py [--build-only]
"""
import sys, os, re, json, datetime, pathlib

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = pathlib.Path(__file__).resolve().parent.parent
EMB = ROOT / "data" / "crowd_model_embed.json"
TPL = ROOT / "picker-template.html"
OUT = ROOT / "v1" / "index.html"  # 新版上线后旧版页面放在 /v1/，原网址进新版
LOG = ROOT / "data" / "update.log"
CN = datetime.timezone(datetime.timedelta(hours=8))
LANG = {"Accept-Language": "zh-CN,zh;q=0.9"}
UA_500 = dict(LANG, **{"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"})
UA_163 = dict(LANG, **{"User-Agent": "Mozilla/5.0 (compatible; dlt-picker-refresh/1.0)"})

OLD_NOTE = "每周一、三、六开奖后，定时任务会把新开奖自动更新进来：在线版打开就是最新的，离线版的文件会被重新生成。"
# 模板里已经直接写成网站的说法；保留替换，是为了旧模板拷进来时也能改对。
# GitHub 的定时会晚好几个小时才跑，所以排成每小时一次（见 .github/workflows/update.yml）。
NEW_NOTE = "每周一、三、六开奖后，网站每小时自动查一次新开奖，查到就更新进来，偶尔会晚几个小时；刷新页面就是最新的。"


def today_cn():
    return datetime.datetime.now(CN).date()


def build():
    t = TPL.read_text(encoding="utf-8")
    e = EMB.read_text(encoding="utf-8")
    assert t.count("__EMBED_JSON__") == 1
    page = t.replace("__EMBED_JSON__", e)
    if OLD_NOTE in page:
        page = page.replace(OLD_NOTE, NEW_NOTE)
    lines = page.split("\n")
    assert lines[0].startswith("<title>") and lines[4].startswith("<style>")
    doc = ('<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n'
           '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
           '<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)} img{max-width:100%} [hidden]{display:none!important}</style>\n'
           + "\n".join(lines[:4]) + "\n</head>\n<body>\n" + "\n".join(lines[4:]) + "\n</body>\n</html>\n")
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(doc, encoding="utf-8", newline="\n")


def finish(status, code=0, **kw):
    res = dict(status=status, **kw)
    with open(LOG, "a", encoding="utf-8") as f:
        print(datetime.datetime.now(CN).isoformat(timespec="seconds"), json.dumps(res, ensure_ascii=False), file=f)
    print("RESULT_JSON: " + json.dumps(res, ensure_ascii=False))
    gh_out = os.environ.get("GITHUB_OUTPUT")
    if gh_out:
        with open(gh_out, "a", encoding="utf-8") as f:
            print("changed=" + ("true" if status == "updated" else "false"), file=f)
    sys.exit(code)


def fetch_500():
    import requests
    r = requests.get("https://datachart.500.com/dlt/history/history.shtml", headers=UA_500, timeout=60)
    r.raise_for_status()
    text = r.content.decode("gbk", errors="replace")
    rows = {}
    for row in re.findall(r'<tr class="t_tr1">(.*?)</tr>', text, flags=re.S):
        cells = [re.sub(r"<[^>]+>", "", c).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", row, flags=re.S)]
        idx = next((i for i, c in enumerate(cells) if re.fullmatch(r"\d{5}", c)), None)
        if idx is None:
            continue
        nums = cells[idx + 1: idx + 8]
        if len(nums) != 7 or not all(re.fullmatch(r"\d{2}", n) for n in nums):
            continue
        date = next((c for c in reversed(cells[idx + 8:]) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", c)), "")
        rows[cells[idx]] = [cells[idx], date] + [int(n) for n in nums]
    return rows


def check_163(issue):
    import requests
    try:
        r = requests.get("https://sports.163.com/caipiao/lottery/dlt/" + issue, headers=UA_163, timeout=30)
        if r.status_code != 200:
            return None, "HTTP %d" % r.status_code
        t = r.content.decode("utf-8", errors="replace")
        if ("第%s期" % issue) not in t:
            return None, "页面不是这一期"
        m = re.search(r"出球顺序[:：]\s*((?:\d{2}\s+){4}\d{2})\s*\|\s*(\d{2}\s+\d{2})", t)
        d = re.search(r"开奖日期[:：]\s*(\d{4}-\d{2}-\d{2})", t)
        if not m or not d:
            return None, "页面里没找到号码"
        return [issue, d.group(1)] + sorted(int(x) for x in m.group(1).split()) + sorted(int(x) for x in m.group(2).split()), "ok"
    except Exception as e:
        return None, type(e).__name__


def expected_next(prev_issue, date):
    yy = "%02d" % (date.year % 100)
    return ("%05d" % (int(prev_issue) + 1)) if yy == prev_issue[:2] else yy + "001"


def valid_numbers(row):
    f, b = row[2:7], row[7:9]
    return len(f) == 5 and len(b) == 2 and f == sorted(set(f)) and b == sorted(set(b)) and 1 <= f[0] and f[-1] <= 35 and 1 <= b[0] and b[-1] <= 12


def main():
    if "--build-only" in sys.argv:
        build()
        print("built", OUT)
        return
    emb = json.loads(EMB.read_text(encoding="utf-8"))
    draws = emb["draws"]
    last = draws[-1]
    try:
        src = fetch_500()
        if len(src) < 20:
            raise RuntimeError("最近 30 期页面只抓到 %d 期，来源页面可能变了" % len(src))
    except Exception as e:
        reason = "抓取 500 彩票网失败：" + type(e).__name__ + " " + str(e)[:200]
        if (today_cn() - datetime.date.fromisoformat(last[1])).days <= 4:
            print("::warning::" + reason + "；手上最新一期还不到 4 天，下个小时再试")
            finish("fetch_failed", 0, reason=reason, last=last)
        finish("aborted", 2, reason=reason, last=last)
    print("500 彩票网返回 %d 期（最近 30 期页）" % len(src))
    overlap = [d for d in draws[-30:] if d[0] in src]
    if len(overlap) < 10:
        finish("aborted", 3, reason="已有数据和来源页面只重叠 %d 期，可能落后太多，需要人工补数" % len(overlap), last=last)
    for d in overlap:
        if src[d[0]] != d:
            finish("aborted", 3, reason="已有数据和来源对不上：%s 期，已有 %s，来源 %s" % (d[0], d, src[d[0]]), last=last)
    new = sorted((r for k, r in src.items() if k > last[0]), key=lambda r: r[0])
    if len(new) > 15:
        finish("aborted", 3, reason="一次多出 %d 期，不正常" % len(new), last=last)
    checks, prev = {}, last
    for r in new:
        try:
            date, pdate = datetime.date.fromisoformat(r[1]), datetime.date.fromisoformat(prev[1])
        except ValueError:
            finish("aborted", 3, reason="日期格式不对：%s" % r, last=last)
        ok = valid_numbers(r) and pdate < date <= today_cn() and date.weekday() in (0, 2, 5) and r[0] == expected_next(prev[0], date)
        if not ok:
            finish("aborted", 3, reason="新开奖没通过检查：%s，上一期是 %s" % (r, prev[:2]), last=last)
        other, why = check_163(r[0])
        if other is None:
            checks[r[0]] = "unchecked: " + why
        elif other == r:
            checks[r[0]] = "match"
        else:
            finish("aborted", 4, reason="两个来源不一致：%s 期，500 彩票网 %s，网易彩票 %s" % (r[0], r, other), last=last)
        prev = r
        print("新开奖：", r[0], r[1], " ".join("%02d" % n for n in r[2:7]), "+", " ".join("%02d" % n for n in r[7:9]), "| 网易彩票核对：", checks[r[0]])
    if not new:
        print("没有新开奖，最新还是", last[0], "期")
        finish("no_new_draws", 0, last=last, total=len(draws))
    emb["draws"] = draws + new
    tmp = EMB.with_name(EMB.name + ".tmp")
    tmp.write_text(json.dumps(emb, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, EMB)
    build()
    if ('["%s"' % new[-1][0]) not in OUT.read_text(encoding="utf-8"):
        finish("aborted", 5, reason="生成的页面里没有新开奖", last=last)
    finish("updated", 0, new=new, checks=checks, last=new[-1], total=len(emb["draws"]))


main()
