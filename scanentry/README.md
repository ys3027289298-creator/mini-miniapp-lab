# scanentry

扫码进入：场景值解析、参数提取、校验、回退，以及客户端到服务端归因接口的原始场景串透传边界。

`node --test` 跑自检（或在仓库根目录 `npm test` 跑全部模块）。

## 与渠道归因事故的关系

事故里“扫码用户被归到直接访问（43%）”涉及两端分工，本模块只承担客户端职责：

- `scene(qr)`：解析二维码 URL 里的 query 键值（格式一），用于客户端落地路由；原有行为与测试保持不变。
- `extractRawScene(input)` / `buildVisitEvent(event)`：把扫码结果或启动参数里的**原始场景串**原样取出，组装成上报事件 `{ sessionId, sceneRaw, referrer, ts }`。
  - 带 `?` 的二维码 URL：优先取 `scene/q/qr` 等载体参数的原始值；没有载体键时返回整段原始 query。
  - 整段就是紧凑编码串时原样返回，不做任何解码。
- 本模块**不提供**紧凑编码的编解码函数。事故中客户端、服务端各写了一份解码且规则漂移（同一个码客户端能识别、服务端解成空），修复方式是把紧凑解码收拢到服务端 `../attribution/src/attribution.mjs` 的 `encodeCompactScene` / `decodeCompactScene` / `parseScene`，客户端只负责把原始串传上来。`scanentry/test/scanentry.test.mjs` 里有一条测试显式断言客户端不再导出这些解码器。

## 相关模块

- `../attribution`：服务端统一场景解码、按会话标识幂等写一次归因、报表页面与导出共用查询。
- `../recompute`：归因表每日重算窗口（T-2 → 当天）与成本曲线规划。
