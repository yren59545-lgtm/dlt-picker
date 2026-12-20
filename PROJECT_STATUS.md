# 大乐透选号器 V2.0 · 项目状态

> 这份文件记"现在做到哪了"。最后更新：2026-12-20 17:30（北京时间）

## 一句话现状
V2 开发和本地测试已完成，**等用户批准上线**。线上仍是旧版（main 分支）。V2 在本地分支 `v2-dev`，没推到 GitHub。完整验收报告见 [ACCEPTANCE_REPORT.md](ACCEPTANCE_REPORT.md)。

## 地址与备份
| 项 | 位置 |
|---|---|
| 线上旧版 | https://yren59545-lgtm.github.io/dlt-picker/ （main 分支根目录） |
| 新版预览页 | https://claude.ai/artifact/4nrMm94JM6udyxTckzaRMJ （只有用户本人能看；数据到 26145，含 26146 冻结记录，2026-12-20 17:11 生成） |
| 本地预览 | `node pipeline/js/serve.mjs 8822` → http://127.0.0.1:8822/v2/ |
| 上线后 | 原地址自动跳到 `/dlt-picker/v2/`，旧版在 `/dlt-picker/v1/` |
| 旧版备份 · git 标签 | `v1-backup-20261220` → f99945d（已在 GitHub） |
| 旧版备份 · 压缩包 | `E:\一些奇怪的想法\备份\dlt-picker-v1-20261220.zip` |
| 旧版 robots 修正 | 分支 `v1-fix-robots` 提交 43dbc1a（在 `E:\一些奇怪的想法\dlt-picker-main` 工作树），等批准后和 V2 一起上 |

## 阶段进度
| 阶段 | 优先级 | 状态 |
|---|---|---|
| 一 读项目、备份 | — | ✅ |
| 二 旧版审计 12 项 | P0 | ✅ 见 TEST_REPORT.md |
| 三 历史数据库 | P1 | ✅ 2963 期；121 期金额待确认（无法裁决，不编造） |
| 四 上期推算下期 | P1 | ✅ 8 种方式、A/B/C 对比、保存不被覆盖、5+3/5+2 |
| 五 统计分析 | P1 | ✅ 走势页：前区 25 项、后区 11 项、10 种窗口 + 自定义、检验 |
| 六 撞号模型重建 | P1 | ✅ 11 种模型样本外比较，正式模型 ridge-alt4 |
| 七 策略实验室 M01–M15 | P2 | ✅ |
| 八 Walk-forward 回测 | P0 | ✅ 泄漏检测 1200 次 0 差异 |
| 九 冻结与复盘 | P1 | 🔶 模拟测试 21 项全部通过；26146 已在本机冻结，**等真实开奖验证** |
| 十 持续学习 | P2 | 🔶 规则和登记表已建（年度重训、M14 每 100 期重训、检查点 30/100/200/500）；要等真实样本积累 |
| 十一 九个页面 | P2 | ✅ 手机/电脑截图在 docs/screenshots |
| 十二 自动化 | P1 | 🔶 workflow 已改好（YAML 校验通过），**未上线**，没在 GitHub 上跑过 |
| 十三 验收 | — | ✅ 报告已交，等批准 |

## 数据源
- 主源：乐彩网全历史文件 `data.17500.cn/dlt_asc.txt`；新开奖用乐彩网单期页。
- 核对：500 彩票网历史页 `datachart.500.com/dlt/history/history.shtml`（robots 允许，最近 30 期）；网易彩票单期页（2020 年起）。
- 官方体彩网接口返回 567（反爬），不访问、不绕过。
- 不能用：500 彩票网 `/dlt/history/newinc/`（robots 禁止，旧版一直在用，修正在 43dbc1a）。

## 下一步
1. 等用户批准 → 按 ACCEPTANCE_REPORT.md 第 18 节上线。
2. 26146 开奖并公布奖金后：在本机或 GitHub 上跑 `python pipeline/py/update_db.py` 和 `node pipeline/js/run.mjs`，完成第一次真实结算和复盘，核对结果。
3. 上线前如果过了 26146，26147 之后在上线前不会自动冻结（GitHub 上跑的还是旧版）；可以在本机手动 `node pipeline/js/run.mjs` 冻结。
4. 2027 年春节休市日期公布后，填进 `v2/data/calendar.json` 的 `closed`。
