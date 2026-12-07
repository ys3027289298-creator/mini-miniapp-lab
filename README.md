# mini-miniapp-lab

小程序端通用能力自检模块

每个模块独立目录，`cd <module> && node --test` 跑自检；仓库根目录 `npm test` 一次跑全部模块（Node 18+，零依赖）。

## 渠道分析报表问题修复（扫码归因 43% 直接访问 → 9%）

围绕一次渠道归因事故，在既有模块约定下补齐了客户端边界与服务端归因能力，四个问题逐条有代码和回归测试对应：

| 事故问题 | 落地位置 | 关键实现 |
| --- | --- | --- |
| 归因写两条、报表取最新，扫码被补写的 direct 覆盖 | `attribution/src/attribution.mjs` | `recordAttributionOnce` 写前按会话标识 `sessionId` 查存在性，同一会话只写一次；`ingestVisit` 场景渠道优先 |
| query 键值与二维码紧凑编码两套解码、客户端/服务端规则漂移 | `attribution/src/attribution.mjs` + `scanentry/src/scanentry.mjs` | 紧凑码 `K1.` 编解码全系统只保留服务端一份（`encodeCompactScene`/`decodeCompactScene`/`parseScene`）；客户端 `extractRawScene`/`buildVisitEvent` 只透传原始串 |
| 重算窗口是前天，当天扫码后天才能归正；缩到当天成本翻三倍 | `recompute/src/recompute.mjs` | `recomputeWindow` 支持 `day-before-yesterday`/`same-day` 窗口与延迟时间线；`planCost`/`analyzeGrowth`/`planRecompute` 按增长曲线和预算规划每天 3 次重算的 3 倍成本 |
| 报表页面与导出口径可能不一致 | `attribution/src/attribution.mjs` | `reportPage` 与 `reportCsv` 共用同一个 `queryChannelReport`；`createReportService` 绑定同一 store |

`attribution/test/attribution.test.mjs` 用 100 个会话的事故夹具做了数字回归：旧的“双写 + 取最新”口径 direct 为 43%，幂等单条 + 统一查询后 direct 为 9%、34 个扫码会话回到真实渠道。

## 模块清单

小程序端能力模块（每个含 `src/<module>.mjs` 与 `test/<module>.test.mjs`）：
`scanentry`（扫码进入）、`tabswitch`、`location`、`payrequest`、`canvasposter`、`navmenu`、`wxauth`、`versioncheck`、`keyboardavoid`、`subscribe`、`devicelogin`、`wxpay`、`sharemsg`、`cloudcall`、`sharecard`、`phonelogin`、`pullrefresh`、`choosefile`。

服务端归因与数据 freshness 模块（本次新增）：
- `attribution`：场景解码、会话幂等归因、报表/导出统一查询。
- `recompute`：重算窗口、成本模型与增长曲线决策。
