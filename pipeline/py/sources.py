"""数据源：抓取与解析。只做普通请求，遵守各站 robots.txt，不绕过任何反爬。

主源  乐彩网 17500.cn 提供的全历史下载 https://data.17500.cn/dlt_asc.txt
      每期 45 个字段：号码、出球顺序、销售额、奖池、九个奖级（注数、单注奖金）、前三个奖级的追加、生肖乐。
核对  500 彩票网历史页 https://datachart.500.com/dlt/history/history.shtml（最近 30 期：号码、奖池、一二等奖、销售额）
      注意：v1 用的 /dlt/history/newinc/history.php 被该站 robots.txt 的 "Disallow: /*/newinc/" 禁止，v2 不再用。
核对  网易彩票单期页 https://sports.163.com/caipiao/lottery/dlt/<期号>（2020 年起才有；全部奖级、追加）
官方  中国体彩网的数据接口对自动访问返回 HTTP 567（反爬），不访问、不绕过；只在页面上注明"以官方公告为准"。
"""
from __future__ import annotations

import datetime as _dt
import hashlib
import re
import time

CN = _dt.timezone(_dt.timedelta(hours=8))
UA_BROWSER = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
              "Accept-Language": "zh-CN,zh;q=0.9"}
UA_163 = {"User-Agent": "Mozilla/5.0 (compatible; dlt-picker-refresh/2.0)", "Accept-Language": "zh-CN,zh;q=0.9"}

URL_17500_FULL = "https://data.17500.cn/dlt_asc.txt"
URL_500_RECENT = "https://datachart.500.com/dlt/history/history.shtml"
URL_163 = "https://sports.163.com/caipiao/lottery/dlt/{issue}"
URL_17500_DETAIL = "https://www.17500.cn/kj/detail-dlt-20{issue}.html"  # robots.txt 允许 /kj/detail-*

TIER_NAMES = ["一等奖", "二等奖", "三等奖", "四等奖", "五等奖", "六等奖", "七等奖", "八等奖", "九等奖"]


def parse_17500_detail(text: str, issue: str) -> dict | None:
    """乐彩网单期页：第2026145期(2026-12-19 周六) … 推荐排行 13 16 17 25 29 01 10 … 投注总额：…元 奖池金额：…元 …
    基本奖级表"一等奖 2 10,000,000 选7中"，追加表在"中奖注数 每注金额 追加"之后；出球顺序与摇奖球套数在页尾。"""
    s = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", re.sub(r"<script.*?</script>|<style.*?</style>", " ", text, flags=re.S)))
    head = re.search(r"第20(\d{5})期\((\d{4}-\d{2}-\d{2})", s)
    if not head or head.group(1) != issue:
        return None
    nums = re.search(r"推荐排行\s+((?:\d{2}\s+){6}\d{2})", s)
    sales = re.search(r"投注总额：([\d,]+)元", s)
    pool = re.search(r"奖池金额：([\d,]+)元", s)
    base = {}
    for name, n, amt in re.findall(r"([一二三四五六七八九]等奖)\s+([\d,]+)\s+([\d,]+)\s+选7中", s):
        base.setdefault(name, [_int(n), _int(amt)])
    addon = {}
    k = s.find("每注金额 追加")
    if k >= 0:
        seg = s[k + 7: k + 400]
        for name, n, amt in re.findall(r"([一二三]等奖)\s+([\d,]+)\s+([\d,]+)", seg):
            addon.setdefault(name, [_int(n), _int(amt)])
    # 两种写法都见过："（本期使用：第2套摇奖球）"（2014 年）和"（本期使用1套摇奖球）"（2026 年）
    order = re.search(r"出球顺序[：:]\s*((?:\d{2}\s+){4}\d{2})\s*\+\s*(\d{2}\s+\d{2})\s*[（(]本期使用[：:]?\s*第?(\d+)套摇奖球", s)
    front = back = None
    if nums:
        v = [int(x) for x in nums.group(1).split()]
        front, back = sorted(v[:5]), sorted(v[5:])
    return {
        "issue": issue, "date": head.group(2), "front": front, "back": back,
        "order": ([int(x) for x in order.group(1).split()] + [int(x) for x in order.group(2).split()]) if order else None,
        "ballset": int(order.group(3)) if order else None,
        "sales": _int(sales.group(1)) if sales else None, "pool": _int(pool.group(1)) if pool else None,
        # 乐彩网页面总列九个奖级名，规则里没有的奖级显示 0 0
        "base": [base.get(TIER_NAMES[k2]) for k2 in range(9)],
        "addon": [addon.get(TIER_NAMES[k2]) if addon.get(TIER_NAMES[k2]) and any(addon[TIER_NAMES[k2]]) else None for k2 in range(3)],
    }


def now_cn() -> _dt.datetime:
    return _dt.datetime.now(CN)


def iso_now() -> str:
    return now_cn().isoformat(timespec="seconds")


class FetchError(Exception):
    pass


def fetch(url: str, headers: dict, timeout: int = 60, encoding: str = "utf-8", retries: int = 2, pause: float = 3.0):
    """普通 GET。返回 (text, meta)。meta 记网址、状态、字节数、SHA-256、北京时间抓取时刻。"""
    import requests
    last = None
    for k in range(retries + 1):
        try:
            r = requests.get(url, headers=headers, timeout=timeout)
            if r.status_code != 200:
                raise FetchError("HTTP %d" % r.status_code)
            raw = r.content
            meta = {"url": url, "status": r.status_code, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "fetched_at": iso_now()}
            return raw.decode(encoding, errors="replace"), meta
        except Exception as e:  # noqa: BLE001 - 记下来，按次数重试
            last = e
            if k < retries:
                time.sleep(pause * (k + 1))
    raise FetchError("%s: %s %s" % (url, type(last).__name__, str(last)[:200]))


def _int(s: str):
    s = s.replace(",", "").strip()
    if s in ("", "-"):
        return None
    return int(s)


# ---------------------------------------------------------------- 乐彩网全历史
def parse_17500_full(text: str) -> list[dict]:
    """解析 dlt_asc.txt。字段位置（0 起）：
    0 期号 1 日期 2-6 前区（升序）7-8 后区 9-15 出球顺序（早期为 "-"）16 销售额 17 奖池
    18-35 一至九等奖（注数, 单注奖金）各两列 36-41 一至三等奖追加（注数, 单注奖金）42-44 生肖乐（按位置推断：销售额、注数、奖金）
    """
    rows = []
    for ln, line in enumerate(text.splitlines(), 1):
        p = line.split()
        if not p:
            continue
        if len(p) != 45:
            raise ValueError("第 %d 行有 %d 个字段，应为 45：%r" % (ln, len(p), line[:120]))
        issue, date = p[0], p[1]
        if not re.fullmatch(r"\d{5}", issue) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
            raise ValueError("第 %d 行期号或日期格式不对：%r" % (ln, line[:60]))
        order = None if p[9] == "-" else [int(x) for x in p[9:16]]
        base = [[_int(p[18 + 2 * k]), _int(p[19 + 2 * k])] for k in range(9)]
        addon = [[_int(p[36 + 2 * k]), _int(p[37 + 2 * k])] for k in range(3)]
        rows.append({
            "issue": issue, "date": date,
            "front": [int(x) for x in p[2:7]], "back": [int(x) for x in p[7:9]],
            "order": order, "sales": _int(p[16]), "pool": _int(p[17]),
            "base": base, "addon": addon, "sx": [_int(p[42]), _int(p[43]), _int(p[44])],
        })
    return rows


# ---------------------------------------------------------------- 500 彩票网最近 30 期
def parse_500_recent(text: str) -> list[dict]:
    """history.shtml 的表格：第一列是摇奖用球（套），然后期号、前区 5、后区 2、奖池、一等奖注数/奖金、二等奖注数/奖金、销售额、日期。"""
    out = []
    for row in re.findall(r'<tr class="t_tr1">(.*?)</tr>', text, flags=re.S):
        cells = [re.sub(r"<[^>]+>", "", c).replace("&nbsp;", "").strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", row, flags=re.S)]
        idx = next((i for i, c in enumerate(cells) if re.fullmatch(r"\d{5}", c)), None)
        if idx is None or len(cells) < idx + 15:
            continue
        nums = cells[idx + 1: idx + 8]
        if not all(re.fullmatch(r"\d{1,2}", n) for n in nums):
            continue
        tail = cells[idx + 8:]
        date = next((c for c in reversed(tail) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", c)), None)
        vals = [_int(c) for c in tail if re.fullmatch(r"[\d,]+|-", c)]
        if len(vals) < 6 or date is None:
            continue
        pool, t1n, t1a, t2n, t2a, sales = vals[:6]
        ballset = cells[idx - 1] if idx >= 1 and re.fullmatch(r"\d", cells[idx - 1]) else None
        out.append({"issue": cells[idx], "date": date, "front": sorted(int(n) for n in nums[:5]), "back": sorted(int(n) for n in nums[5:]),
                    "pool": pool, "t1": [t1n, t1a], "t2": [t2n, t2a], "sales": sales, "ballset": int(ballset) if ballset else None})
    return out


# ---------------------------------------------------------------- 网易彩票单期页
def _strip(t: str) -> str:
    t = re.sub(r"<script.*?</script>|<style.*?</style>", " ", t, flags=re.S)
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", t))


def parse_163(text: str, issue: str) -> dict | None:
    """返回 None 表示页面不是这一期（网易 2020 年以前的期没有页面）。销售额和奖池网易只给到 0.01 亿元。"""
    s = _strip(text)
    if ("%s期" % issue) not in s:
        return None
    m = re.search(r"开奖日期[:：]\s*(\d{4}-\d{2}-\d{2})", s)
    nums = re.search(r"((?:\d{2}\s+){6}\d{2})\s*开奖号码", s)
    order = re.search(r"出球顺序[:：]\s*((?:\d{2}\s+){4}\d{2})\s*\|\s*(\d{2}\s+\d{2})", s)
    sales = re.search(r"([\d.]+)\s*亿\s*元\s*本期全国销售金额", s)
    pool = re.search(r"本期全国销售金额\s*([\d.]+)\s*亿\s*元\s*奖池滚存", s)
    tiers = {}
    rows_ok = True
    seg = s[s.find("应派奖金合计"):] if "应派奖金合计" in s else ""
    cur = None
    # 每行"[奖级] 基本|追加 注数 单注奖金 应派合计"；追加行前面没有奖级名，沿用上一行的
    for name, kind, n, amt, tot in re.findall(r"(?:([一二三四五六七八九]等奖)\s*)?(基本|追加)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)", seg):
        cur = name or cur
        if cur is None:
            continue
        key = (cur, kind)
        if key not in tiers:
            tiers[key] = [_int(n), _int(amt)]
            if _int(n) * _int(amt) != _int(tot):
                rows_ok = False
    front = back = None
    if nums:
        v = [int(x) for x in nums.group(1).split()]
        front, back = sorted(v[:5]), sorted(v[5:])
    return {
        "issue": issue, "date": m.group(1) if m else None, "front": front, "back": back,
        "order": ([int(x) for x in order.group(1).split()] + [int(x) for x in order.group(2).split()]) if order else None,
        "sales_yi": float(sales.group(1)) if sales else None, "pool_yi": float(pool.group(1)) if pool else None,
        "base": [tiers.get((TIER_NAMES[k], "基本")) for k in range(9)],
        "addon": [tiers.get((TIER_NAMES[k], "追加")) for k in range(3)],
        "rows_ok": rows_ok and bool(tiers),  # 每行 注数×单注奖金 = 应派合计
        "parser": 2,
    }
