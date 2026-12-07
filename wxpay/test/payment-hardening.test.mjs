
// 支付事故五道防线的回归测试：
// 1 排序签名 + 签名字段排除 + 重放稳定
// 2 元转分往返校验
// 3 双密钥轮换验签
// 4 渠道单号唯一索引去重、重复回调成功但不改状态
// 5 退款/下单签名按接口隔离，参数集合一致才可共用
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  yuanToFen,
  order,
  sign,
  canonicalSorted,
  canonicalInsertion,
  hmacSign,
  safeEqualSignature,
  createKeyring,
  callback,
  CallbackRecordStore,
  DuplicateCallbackError,
  OrderBook,
  processCallback,
  signOrder,
  signRefund,
  verifyInterfaceSignature,
  legacySharedOrderSign,
  assertParamSet,
  paramSetsEqual,
  interfacesShareSigner,
  SIGN_INTERFACES,
  reconcile,
  reconcileCallbacks,
  CALLBACK_RECORD_DDL,
} from "../src/wxpay.mjs";

const KEY = "unit-test-key";
const RING = createKeyring([KEY]);

function signedPayload(params, key = KEY) {
  return { ...params, sign: sign(params, key) };
}

function shuffled(obj, rand = Math.random) {
  const entries = Object.entries(obj);
  for (let i = entries.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  return Object.fromEntries(entries);
}

// ---------------- 问题 2：金额单位 ----------------

test("元转分：常用金额换算正确", () => {
  assert.equal(yuanToFen(1), 100);
  assert.equal(yuanToFen(1.5), 150);
  assert.equal(yuanToFen(19.99), 1999);
  assert.equal(yuanToFen(0.01), 1);
  assert.equal(yuanToFen(1000), 100000);
  assert.equal(yuanToFen("12.34"), 1234);
});

test("元转分：一元不会变成一分（事故复现）", () => {
  // 错误做法：把元数值直接当分传给渠道 -> 1 分
  const wrongDirectFen = 1;
  // 正确做法：转换并校验 -> 100 分
  const correctFen = yuanToFen(1);
  assert.equal(wrongDirectFen, 1);
  assert.equal(correctFen, 100);
  assert.equal(correctFen / 100, 1);
});

test("元转分：超过分精度的输入被往返校验拒绝", () => {
  for (const bad of [1.005, 0.001, 0.0001]) {
    assert.throws(() => yuanToFen(bad), (e) => e.code === "amount_precision_loss");
  }
});

test("元转分：非数值与非正数被拒绝", () => {
  assert.throws(() => yuanToFen("abc"), (e) => e.code === "amount_not_number");
  assert.throws(() => yuanToFen(NaN), (e) => e.code === "amount_not_number");
  assert.throws(() => yuanToFen(0), (e) => e.code === "amount_not_positive");
  assert.throws(() => yuanToFen(-9), (e) => e.code === "amount_not_positive");
});

test("order 下单参数内部完成元转分", () => {
  assert.deepEqual(order("o1", 1.5, "openid-1"), { outTradeNo: "o1", amountFen: 150, openid: "openid-1" });
  assert.equal(order("o2", 1, "u").amountFen, 100);
});

// ---------------- 问题 1：排序签名 ----------------

test("排序规范串与插入顺序无关", () => {
  assert.equal(canonicalSorted({ a: 1, b: 2 }), "a=1&b=2");
  assert.equal(canonicalSorted({ b: 2, a: 1 }), "a=1&b=2");
  assert.equal(sign({ a: 1, b: 2 }, KEY), sign({ b: 2, a: 1 }, KEY));
});

test("同一笔订单重放两次签名相同", () => {
  const params = { outTradeNo: "T1", amountFen: 150, openid: "oX" };
  assert.equal(sign(params, KEY), sign({ ...params }, KEY));
  assert.equal(sign(params, KEY), sign(shuffled(params), KEY));
});

test("参数值变化签名变化（哈希敏感性）", () => {
  assert.notEqual(sign({ a: 1 }, KEY), sign({ a: 2 }, KEY));
  assert.notEqual(sign({ a: 1 }, "k1"), sign({ a: 1 }, "k2"));
});

test("签名字段在拼接前排除，不参与签名", () => {
  assert.equal(canonicalSorted({ a: 1, sign: "deadbeef" }), "a=1");
  assert.equal(sign({ a: 1, sign: "x" }, KEY), sign({ a: 1 }, KEY));
});

test("插入顺序拼接在顺序变化时产生不同规范串（事故机理）", () => {
  const p1 = { outTradeNo: "T1", amountFen: 100, openid: "o1" }; // order() 的插入顺序
  const p2 = { amountFen: 100, openid: "o1", outTradeNo: "T1" }; // 按键名排序后的构造
  assert.notEqual(canonicalInsertion(p1), canonicalInsertion(p2));
  // 而排序拼接两边一致
  assert.equal(canonicalSorted(p1), canonicalSorted(p2));
});

test("签名比较是常量时间且长度不同不抛异常", () => {
  const sig = sign({ a: 1 }, KEY);
  assert.equal(safeEqualSignature(sig, sig), true);
  assert.equal(safeEqualSignature(sig, "bad"), false);
  assert.equal(safeEqualSignature(null, sig), false);
});

test("对照实验不变量：蒙特卡洛下排序策略零不一致，插入策略必然出现不一致", () => {
  // 小样本内嵌实验：固定种子，模拟 2000 组参数、两种随机构造顺序
  let seed = 20261208;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pool = ["outTradeNo", "amountFen", "openid", "subject", "body", "notifyUrl", "attach", "timeStamp"];
  let sortedMismatch = 0;
  let insertionMismatch = 0;
  let insertionMatchesSorted = 0;
  const trials = 2000;
  for (let t = 0; t < trials; t++) {
    const k = 3 + Math.floor(rnd() * 5);
    const fields = shuffled(Object.fromEntries(pool.map((f) => [f, f[0] + t])), rnd);
    const names = Object.keys(fields).slice(0, k);
    const base = Object.fromEntries(names.map((n) => [n, `${n}-${t}`]));
    const a = shuffled(base, rnd);
    const b = shuffled(base, rnd);
    if (sign(a, KEY) !== sign(b, KEY)) sortedMismatch++;
    if (canonicalInsertion(a) !== canonicalInsertion(b)) insertionMismatch++;
    if (hmacSign(canonicalInsertion(a), KEY) === sign(base, KEY)) insertionMatchesSorted++;
  }
  assert.equal(sortedMismatch, 0);
  assert.ok(insertionMismatch > trials * 0.9, `插入顺序重放不一致率应接近 1-1/K!，实际 ${insertionMismatch}/${trials}`);
  assert.ok(insertionMatchesSorted < trials * 0.2, "随机插入顺序碰巧等于排序顺序应为小概率");
});

// ---------------- 问题 3：回调验签 + 双密钥轮换 ----------------

test("默认密钥回调入口：坏签名拒绝、合法签名通过", () => {
  assert.equal(callback({ sign: "bad" }).reason, "bad_sign");
  const p = { outTradeNo: "a", amountFen: 1 };
  assert.equal(callback({ ...p, sign: sign(p) }).ok, true);
});

test("双密钥环：当前密钥与上一版密钥签名的回调都能验过", () => {
  const ring = createKeyring([
    { id: "current-2026-12", secret: "K2" },
    { id: "previous-2026-09", secret: "K1" },
  ]);
  const p = { outTradeNo: "o1", channelTradeNo: "C1", amountFen: 100 };
  const byNew = signedPayload(p, "K2");
  const byOld = signedPayload(p, "K1");
  assert.deepEqual(ring.verify(byNew, byNew.sign), { ok: true, keyId: "current-2026-12" });
  assert.deepEqual(ring.verify(byOld, byOld.sign), { ok: true, keyId: "previous-2026-09" });
  // 出站签名永远用当前密钥
  assert.equal(ring.sign(p), sign(p, "K2"));
});

test("只配当前密钥时，旧密钥签名的回调被拒（复现轮换未通知回调侧）", () => {
  const currentOnly = createKeyring([{ id: "current", secret: "K2" }]);
  const oldCallback = signedPayload({ outTradeNo: "o1", channelTradeNo: "C1" }, "K1");
  assert.equal(currentOnly.verify(oldCallback, oldCallback.sign).reason, "bad_sign");
  const dual = createKeyring(["K2", "K1"]);
  assert.equal(dual.verify(oldCallback, oldCallback.sign).ok, true);
});

test("密钥环对伪造签名返回 bad_sign", () => {
  const ring = createKeyring(["K1", "K2"]);
  assert.equal(ring.verify({ a: 1, sign: "ffffff" }, "ffffff").reason, "bad_sign");
});

// ---------------- 问题 4：重复回调幂等 + 唯一索引 ----------------

test("回调记录表对渠道单号有唯一约束语义", () => {
  const store = new CallbackRecordStore();
  store.insert({ channelTradeNo: "C1", outTradeNo: "O1" });
  assert.throws(
    () => store.insert({ channelTradeNo: "C1", outTradeNo: "O1" }),
    (e) => e instanceof DuplicateCallbackError && e.code === "ER_DUP_ENTRY",
  );
  assert.equal(store.size, 1);
  assert.match(CALLBACK_RECORD_DDL, /UNIQUE KEY uk_channel_trade_no \(channel_trade_no\)/);
});

test("首次回调推进订单一次并记录推进次数", () => {
  const book = new OrderBook([{ outTradeNo: "O1", amountFen: 100 }]);
  const store = new CallbackRecordStore();
  const payload = signedPayload({ outTradeNo: "O1", channelTradeNo: "C1", amountFen: 100, status: "paid" });
  const r = processCallback(payload, { keyring: RING, records: store, book });
  assert.deepEqual(r, {
    ok: true, duplicate: false, advanced: true, keyId: "key-0",
    channelTradeNo: "C1", advanceCount: 1,
  });
  assert.equal(book.get("O1").status, "paid");
  assert.equal(book.get("O1").advanceCount, 1);
  assert.equal(store.size, 1);
});

test("同一渠道单号重复投递：返回成功但不再次推进", () => {
  const book = new OrderBook([{ outTradeNo: "O1", amountFen: 100 }]);
  const store = new CallbackRecordStore();
  const payload = signedPayload({ outTradeNo: "O1", channelTradeNo: "C1", amountFen: 100, status: "paid" });
  const first = processCallback(payload, { keyring: RING, records: store, book });
  const second = processCallback(payload, { keyring: RING, records: store, book });
  const third = processCallback(payload, { keyring: RING, records: store, book });
  assert.equal(first.advanced, true);
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.advanced, false);
  assert.equal(third.duplicate, true);
  assert.equal(book.get("O1").advanceCount, 1); // 推进次数没有重复
  assert.equal(book.get("O1").events.length, 1);
  assert.equal(store.size, 1); // 唯一索引下只有一条回调记录
});

test("两个处理者交错处理同一回调，唯一索引保证只推进一次", () => {
  const book = new OrderBook([{ outTradeNo: "O1", amountFen: 100 }]);
  const store = new CallbackRecordStore();
  const payload = signedPayload({ outTradeNo: "O1", channelTradeNo: "C1", amountFen: 100 });
  // A 先完成插入+推进；B 的插入撞上唯一索引
  const a = processCallback(payload, { keyring: RING, records: store, book });
  const b = processCallback(payload, { keyring: RING, records: store, book });
  assert.equal(a.advanced, true);
  assert.equal(b.duplicate, true);
  assert.equal(book.get("O1").advanceCount, 1);
});

test("坏签名回调不写记录、不推进", () => {
  const book = new OrderBook([{ outTradeNo: "O1", amountFen: 100 }]);
  const store = new CallbackRecordStore();
  const r = processCallback({ outTradeNo: "O1", channelTradeNo: "C1", sign: "bad" }, { keyring: RING, records: store, book });
  assert.equal(r.reason, "bad_sign");
  assert.equal(store.size, 0);
  assert.equal(book.get("O1").status, "pending");
});

test("缺渠道单号或订单金额不符被拒", () => {
  const store = new CallbackRecordStore();
  const book = new OrderBook([{ outTradeNo: "O1", amountFen: 100 }]);
  const noCh = signedPayload({ outTradeNo: "O1", amountFen: 100 });
  assert.equal(processCallback(noCh, { keyring: RING, records: store, book }).reason, "no_channel_trade_no");
  const badAmount = signedPayload({ outTradeNo: "O1", channelTradeNo: "C2", amountFen: 200 });
  assert.equal(processCallback(badAmount, { keyring: RING, records: store, book }).reason, "amount_mismatch");
  assert.equal(store.size, 0);
});

// ---------------- 问题 5：退款签名按接口隔离 ----------------

test("下单与退款参数集合不同，不能共用签名函数", () => {
  assert.equal(interfacesShareSigner("order", "refund"), false);
  assert.equal(paramSetsEqual(["a", "b"], ["b", "a"]), true);
  assert.equal(paramSetsEqual(SIGN_INTERFACES.order.paramNames, SIGN_INTERFACES.refund.paramNames), false);
});

test("退款用自己的签名函数，渠道退款验签通过", () => {
  const refund = { outTradeNo: "O1", refundNo: "R1", refundAmountFen: 50 };
  const sig = signRefund(refund, KEY);
  assert.equal(verifyInterfaceSignature("refund", { ...refund, sign: sig }, KEY).ok, true);
});

test("下单用下单签名函数，渠道下单验签通过", () => {
  const o = order("O1", 1.5, "openid-1");
  const sig = signOrder(o, KEY);
  assert.equal(verifyInterfaceSignature("order", { ...o, sign: sig }, KEY).ok, true);
});

test("退款复用下单签名函数（事故写法）永远验不过", () => {
  const refund = { outTradeNo: "O1", refundNo: "R1", refundAmountFen: 50 };
  const legacySig = legacySharedOrderSign(refund, KEY);
  const r = verifyInterfaceSignature("refund", { ...refund, sign: legacySig }, KEY);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "bad_sign");
  // 且 legacy 串与正确退款串确实不同
  assert.notEqual(legacySig, signRefund(refund, KEY));
});

test("参数集合与接口声明不一致时显式报错（多 openid / 缺 refundNo）", () => {
  assert.throws(
    () => signRefund({ outTradeNo: "O1", refundNo: "R1", refundAmountFen: 50, openid: "x" }, KEY),
    (e) => e.code === "param_set_mismatch" && e.extra.includes("openid"),
  );
  assert.throws(
    () => assertParamSet("refund", { outTradeNo: "O1", refundAmountFen: 50 }),
    (e) => e.code === "param_set_mismatch" && e.missing.includes("refundNo"),
  );
});

test("按接口验签遇到参数集合缺失返回 param_set_mismatch 而不是 bad_sign", () => {
  const r = verifyInterfaceSignature("refund", { outTradeNo: "O1", sign: sign({ outTradeNo: "O1" }, KEY) }, KEY);
  assert.equal(r.reason, "param_set_mismatch");
});

// ---------------- 对账 ----------------

test("原有订单对账：缺失与金额不符定位到单号", () => {
  assert.deepEqual(reconcile([{ outTradeNo: "a", amountFen: 1 }], []).miss, ["a"]);
  const r = reconcile(
    [{ outTradeNo: "a", amountFen: 1 }],
    [{ outTradeNo: "a", amountFen: 2 }],
  );
  assert.deepEqual(r.diff, ["a"]);
  assert.equal(reconcile([{ outTradeNo: "a", amountFen: 1 }], [{ outTradeNo: "a", amountFen: 1 }]).ok, true);
});

test("回调记录对账：已支付无记录、脏记录、金额不符都能发现", () => {
  const book = new OrderBook([
    { outTradeNo: "PaidNoCb", amountFen: 100, status: "paid" },
    { outTradeNo: "Ok", amountFen: 100, status: "paid" },
    { outTradeNo: "Amt", amountFen: 100, status: "paid" },
  ]);
  const store = new CallbackRecordStore();
  store.insert({ channelTradeNo: "C-OK", outTradeNo: "Ok", amountFen: 100 });
  store.insert({ channelTradeNo: "C-AMT", outTradeNo: "Amt", amountFen: 999 });
  store.insert({ channelTradeNo: "C-ORPHAN", outTradeNo: "Ghost", amountFen: 1 });
  const r = reconcileCallbacks(book, store);
  assert.deepEqual(r.missingCallback, ["PaidNoCb"]);
  assert.deepEqual(r.amountMismatch, ["Amt"]);
  assert.deepEqual(r.orphanRecords, ["C-ORPHAN"]);
  assert.equal(r.ok, false);
});

// 防止测试文件本身的实验辅助被误用：源码中两种规范函数都真实导出
test("两种拼接策略都在模块中导出，供对照脚本调用", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "wxpay.mjs"), "utf8");
  assert.match(src, /export function canonicalSorted/);
  assert.match(src, /export function canonicalInsertion/);
});
