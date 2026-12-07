# attribution

服务端渠道归因：场景参数统一解码、会话级幂等写入、渠道报表与导出的同一份查询逻辑。

`node --test` 跑自检（25 个用例），或仓库根目录 `npm test`。

## 对应事故的三处修复

### 1. 归因只写一次，按会话标识幂等（直接访问 43% → 9%）

旧逻辑先按场景参数写一条归因，随后又按来源地址补一条；两条并存，报表按时间取最新一条，补写的 `direct` 覆盖了扫码渠道。

- `createAttributionStore()`：归因表（`bySession` 以会话标识为键，生产环境对应会话唯一约束）。
- `recordAttributionOnce(store, record)`：**写之前先查 `sessionId` 是否已存在**；已存在则不插入，返回已有记录。
- `ingestVisit(store, event)`：服务端归因入口，把客户端上报事件归并成唯一一条记录。渠道优先级：场景参数显式渠道 > 来源地址渠道 > `direct`。空来源（扫码落地页通常没有 referrer）才落 `direct`；有来源但识别不出归 `referral`，不再一律压成直接访问。
- 事故数字回归见 `test/attribution.test.mjs` 的「事故夹具」用例：100 个会话（34 个被双写覆盖的扫码、9 个真直接、57 个其他来源）。复刻旧的“每会话取时间最新一条”口径得到 direct 43%；走幂等单条 + `queryChannelReport` 得到 direct 9%，34 个扫码会话回到 `qrcode_booth`。

### 2. 两种场景格式的解码收拢到服务端唯一一份

- 格式一 query 键值：`parseQueryString` / `parseScene`（支持完整二维码 URL、裸 query、`scene=` 载体内嵌）。
- 格式二二维码紧凑编码 `K1.<base64url(规范化 query)>`：`encodeCompactScene` / `decodeCompactScene`，是全系统唯一的紧凑编解码实现。解码对历史变体宽容（可带/不带 `K1.` 前缀、base64url 无填充或标准 base64 带填充、中文 UTF-8）。
- `test/attribution.test.mjs` 的「事故复现」用例在测试内复刻了旧服务端副本漏剥前缀导致解成空的漂移规则，断言同一原始串在新解码器下稳定拿到渠道；客户端 `scanentry` 只透传原始串。

### 4. 报表页面与导出共用同一份查询

- `queryChannelReport(recordsOrStore, { from, to })`：唯一查询逻辑——会话级记录 → 时间窗过滤（左闭右开）→ 渠道分组与占比。
- `reportPage` 返回页面视图模型；`reportCsv` 把**同一个 report** 渲染成 CSV（UTF-8 BOM、CRLF、转义）。
- `createReportService(store)` 把 `page()` 与 `csv()` 绑到同一 store、同一查询；测试断言页面每个渠道数字都出现在 CSV 中。

## 典型用法

```js
import { createReportService } from './src/attribution.mjs';
import { buildVisitEvent } from '../scanentry/src/scanentry.mjs';

const svc = createReportService();
svc.ingest(buildVisitEvent({ sessionId: 's1', scanResult: 'pages/landing?channel=qr_booth' }));
console.log(svc.page()); // 页面口径
console.log(svc.csv());  // 导出口径，底层是同一个 queryChannelReport
```

本模块零依赖，纯 ESM，Node 18 可直接运行。
