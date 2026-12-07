# recompute

归因表每日定时重算的窗口语义与成本规划。

`node --test` 跑自检（12 个用例），或仓库根目录 `npm test`。

## 对应事故的第三个问题：数据新鲜度

旧定时任务每天重算的窗口是「前天」（运行日 D 的 T-2 分区）。于是 D 日扫码的用户：

- D+1（明天）的任务窗口是 D-1，覆盖不到 D，报表仍显示直接访问；
- D+2（后天）的窗口才是 D，才归到正确渠道。

`recomputeWindow({ now, mode })` 把两种窗口写成可测的日期逻辑（按北京时间 UTC+8 划日界，时区可注入）：

- `mode: 'day-before-yesterday'`（旧）：窗口 `[D-2 00:00, D-1 00:00)`，`lagDays = 2`，`partitionKey` 为 D-2。
- `mode: 'same-day'`（修复）：窗口 `[D 00:00, now)`（`completeDay` 时右端取次日 00:00），`lagDays = 0`。
- `firstCoveringRun` + `windowCovers` 在测试里复刻事故时间线：D 日 09:00 的扫码，旧策略要 D+2 02:00 那次运行才覆盖；新策略当天 10:00 的运行即覆盖。

## 三倍成本与增长曲线

窗口缩到当天后，为保证当天新鲜度需要在一天内多次重算（`maxStalenessHours = 8` → 每天 `ceil(24/8) = 3` 次），相对旧方案每天 1 次计算量翻 3 倍。

- `planCost({ dailyVolumes, runsPerDay, windowDays, unitCost })`：成本 = 日行数 × 窗口天数 × 每日次数 × 单行成本。
- `analyzeGrowth(dailyVolumes)` / `projectVolumes(...)`：从数据量曲线算几何日均增长率、倍增天数，并外推未来用量。
- `planRecompute({ dailyVolumes, budget, maxStalenessHours, horizonDays })`：把增长曲线（可外推）代入成本模型与预算比较——预算内选 `same-day`（返回 `costMultiplier = 3`）；成本超预算则回退 `day-before-yesterday` 并给出扩容/放宽新鲜度的理由。成本是否可承受由数据量增长曲线决定，而不是拍脑袋。

本模块零依赖，纯 ESM，Node 18 可直接运行。
