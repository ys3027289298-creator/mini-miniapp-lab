# subscribe

订阅消息可靠性自检模块。对应一次发货通知事故的四项修复：

1. 模板被平台下架后无感知 —— 发送前探测模板，失败即标记，运营有失效模板视图，发送前校验通过率可统计。
2. 一次性订阅授权被当成永久额度 —— 每次平台受理成功后扣减额度，扣到零不准排队，发送前再校验有效期。
3. 发送链路硬化 —— 探测、额度闸门全部通过才调平台接口，任何一关不过都不发请求。
4. 平台不主动通知模板变更 —— 提供每日全量巡检任务，扫描周期由模板变更频率定出。

所有核心函数都是纯函数，平台探测与平台发送以依赖注入传入，不依赖网络和外部服务。

## 跑自检

```bash
# 本模块全部用例（原有用例 + 可靠性用例）
node --test subscribe/test/

# 仓库全量自检
node --test

# 事故链路可运行演示（内存假平台，带不变量断言）
node subscribe/scripts/incident-demo.mjs
```

Node 18+ 即可，无第三方依赖。

## 数据模型

模板登记表（对应库里的模板表，一行一个模板编号）：

```js
{ id: 'TPL_SHIP_NOTIFY', status: 'active' | 'invalid', reason, code, markedAt, failCount, lastCheckedAt }
```

订阅记录表（下单时前端弹授权框，授权结果回写）：

```js
{ openid: 'u1', template: 'TPL_SHIP_NOTIFY', granted: 1, sent: 0, expiresAt }
// granted：本次授权拿到的一次性条数；sent：已用条数；剩余额度 = granted - sent
```

## 接口

原有契约保持不变：`canRequest(template, granted, { max })`、`send(record, payload, now)`、`dedupe(popups, key)`。

额度与授权：

- `quotaLeft(record)`：剩余可发条数，下限 0。
- `consumeQuota(record, count = 1)`：返回扣减后的新记录（`sent` 增加、带 `left`），由调用方回写数据库；不改原记录。
- `checkSendable(record, now)`：排队/发送共用闸门，失败原因码 `no_quota`、`expired`。
- `needsReauthorization(record, now)`：额度归零或过期后必须重新申请授权。
- `grantQuota(record, amount, { now, ttlMs } | { expiresAt })`：把一次新授权结果追加进订阅记录。

模板探测与标记：

- `templateIdOf(template)`：兼容字符串编号和 `id/templateId/template_id` 行字段。
- `normalizeProbe(raw)`：把布尔、`{ valid }`、平台风格 `{ errcode }` 归一为 `{ valid, reason, code }`；`errcode 40037/40038` 判为模板失效。
- `probeTemplate(template, probe, now)`：用编号调注入的 `probe(templateId)`，返回 `{ templateId, valid, reason, code, at }`；探测抛错收成 `probe_exception`。
- `applyCheck(templates, check, now)`：按探测结果不可变更新模板表，失败置 `invalid` 并记 `markedAt/reason/failCount`，恢复通过回到 `active`。
- `markInvalid(templates, id, reason, now, meta)`：显式标记失效。
- `invalidTemplates(templates)`：运营视图，所有被标出的模板；`activeTemplates(templates)`：在用（未失效、未归档）模板，巡检扫这批。

通过率统计：

- `passRate(passed, total)`：通过率式子，空样本记 0。
- `validationStats(checks)`：返回 `{ total, passed, failed, passRate }`，`checks` 元素为 `probeTemplate` 产物或布尔。
- `createValidationMetrics()`：跨批次累计器，`record(check)` / `stats()` / `reset()`。

排队与发送：

- `enqueue(queue, job, { now, templates })`：入队闸门。模板缺失返回 `no_template`；模板表中已失效返回 `template_invalid`；额度不足 `no_quota`；过期 `expired`。拒绝时返回原队列，通过时返回新队列。
- `normalizeSendResult(raw)`：平台发送返回归一，`errcode 0` 为受理成功，`40037/40038` 标 `templateInvalid`。
- `dispatch(job, deps)`：单条硬化链路，顺序为探测模板 → 额度/有效期闸门 → 调 `deps.send(request)` → 受理成功才 `consumeQuota`。返回里的 `stage` 标明卡点（`template_check/quota/platform_send/sent`）；探测失败或平台判模板失效时带 `mark` 标记指令，且不扣额度。
- `flushQueue(queue, deps)`：批量排空，汇总 `{ processed, sent, failed, results, checks, stats, templates, marked, recordUpdates }`；`recordUpdates` 是需要回写订阅表的新记录，`templates` 是应用全部探测结果后的模板表。

定时巡检：

- `scanTemplates(templates, probe, now)`：每日任务体，扫描全部在用模板、逐个探测、标记失效、产出统计与运营视图。
- `scanInterval(frequency, { baseMs, minMs })`：周期由变更频率定出。字符串档位 `low/normal/medium/high` 映射 7 天/1 天/6 小时/1 小时；数字按日均变更次数 `一天 / max(1, 次数)` 缩短并夹在 `[1 小时, 1 天]`；缺省为每天。
- `nextScanAt(lastScanAt, frequency)`、`shouldScan(lastScanAt, now, intervalMs)`：调度时间判断。
- `createDailyScanTask({ templates, probe, now, cron, intervalMs })`：返回 `{ name, cron: '17 3 * * *', intervalMs, run() }`，把 `run` 挂到 crontab 或平台定时触发器即可。

## 生产接线

把注入的假函数换成真实平台调用即可，例如 `probe: (id) => fetch(模板校验接口)`、`send: (req) => 调用订阅消息发送接口`（返回 `{ errcode }`）。`flushQueue` 返回的 `recordUpdates` 要回写订阅记录表，`templates`/`marked` 要落到模板表并推给运营后台；`createDailyScanTask` 的 `run` 每天定时执行一次。
