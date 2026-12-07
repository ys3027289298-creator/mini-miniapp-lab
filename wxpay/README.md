# wxpay

支付链路自检模块：下单、签名、金额单位、回调验签与幂等、退款签名隔离、对账。

```bash
node --test wxpay/          # 跑 wxpay 全部自检（原 10 个 + 事故防线回归 31 个）
node wxpay/scripts/payment-incident-demo.mjs   # 复现事故并跑两种签名策略对照，产出 artifacts/wxpay-payment-incident.json
```

## 五道防线（对应支付改造事故）

1. **签名顺序**：`sign(params, key)` 先剔除 `sign` 字段，再 `Object.keys().sort()` 按键名排序拼接，最后 HMAC-SHA256。同一订单任意构造顺序、重放多少次签名都相同。`canonicalInsertion()` 是事故写法，仅用于对照实验。
2. **金额单位**：渠道要分、业务是元，统一走 `yuanToFen(yuan)`；转换带往返校验——`toFixed(2)` 格式化前后数值相等，且 `amountFen / 100 === 原值`，不满足抛 `AmountUnitError`（`amount_precision_loss` / `amount_roundtrip_failed`）。
3. **回调双密钥**：`createKeyring([current, previous])` 按顺序持有密钥，`keyring.verify(payload, sign)` 两个密钥都试一次；轮换窗口内新旧密钥签名的回调都能验过。出站 `keyring.sign()` 永远用当前密钥。
4. **重复回调幂等**：`CallbackRecordStore` 模拟 `callback_records` 表上 `uk_channel_trade_no` 唯一索引（DDL 见 `CALLBACK_RECORD_DDL`）；`processCallback()` 验签后按渠道单号去重，重复投递返回 `{ ok:true, duplicate:true, advanced:false }`，对渠道 ACK 成功但订单状态不推进；`OrderBook.advanceCount`/`events` 记录推进次数。
5. **退款签名按接口分开**：`SIGN_INTERFACES` 声明各接口参数名集合（下单含 `openid`，退款含 `refundNo/refundAmountFen`）；`signOrder()` / `signRefund()` 先 `assertParamSet` 核对集合再签名。两个接口能否共用签名函数的唯一判据是 `interfacesShareSigner(a,b)`（参数名集合完全一致）。`legacySharedOrderSign()` 复现“退款复用下单签名函数”的事故写法。

另有 `reconcile(local, remote)`（订单缺失/金额不符定位单号）与 `reconcileCallbacks(book, records)`（已支付无回调记录、脏记录、回调金额不符）供每日定时对账使用。

事故复盘与两种拼接策略的实现量/出错概率对照见 `artifacts/wxpay-payment-incident.md` 与 `artifacts/wxpay-payment-incident.json`。
