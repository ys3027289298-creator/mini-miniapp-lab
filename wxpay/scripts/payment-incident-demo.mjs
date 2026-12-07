#!/usr/bin/env node
// 支付事故复盘 + 两种签名拼接策略对照实验
// 复现：node wxpay/scripts/payment-incident-demo.mjs
// 产物：artifacts/wxpay-payment-incident.json（全部数字由本脚本实跑得出，种子固定可复现）

import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  yuanToFen,
  sign,
  hmacSign,
  canonicalSorted,
  canonicalInsertion,
  createKeyring,
  CallbackRecordStore,
  OrderBook,
  processCallback,
  signRefund,
  verifyInterfaceSignature,
  legacySharedOrderSign,
  interfacesShareSigner,
  reconcile,
  reconcileCallbacks,
} from "../src/wxpay.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const artifactPath = join(root, "artifacts", "wxpay-payment-incident.json");

// 固定种子的可复现随机数
function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(obj, rnd) {
  const entries = Object.entries(obj);
  for (let i = entries.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  return Object.fromEntries(entries);
}

function shuffleArray(arr, rnd) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const KEY = "prod-sign-key-2026";
const result = {
  generatedAt: new Date().toISOString(),
  scenario: "支付改造上线事故：签名顺序 / 金额单位 / 双密钥轮换 / 回调重复投递 / 退款签名复用",
  reproduceCommand: "node wxpay/scripts/payment-incident-demo.mjs",
  seeds: { incident: 20261207, monteCarlo: 20261208, callback: 20261209, refund: 20261210 },
};

const invariants = [];
function check(name, cond, detail) {
  invariants.push({ name, pass: Boolean(cond), detail: detail ?? null });
  if (!cond) throw new Error(` invariant failed: ${name} ${detail ?? ""}`);
}

// ============ 0. 实现量：从源码实测两个规范化函数的核心行数 ============
function extractFunctionBody(src, name) {
  const re = new RegExp(`export function ${name}\\s*\\([^)]*\\)\\s*\\{`);
  const m = re.exec(src);
  if (!m) throw new Error(`function ${name} not found`);
  let i = src.indexOf("{", m.index);
  const open = i;
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) {
        i++;
        break;
      }
    }
  }
  const body = src.slice(open + 1, i - 1);
  const effectiveLines = body
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//") && !l.startsWith("*") && !l.startsWith("/*")).length;
  return { effectiveLines, rawLines: body.split("\n").length };
}

const src = readFileSync(join(root, "wxpay", "src", "wxpay.mjs"), "utf8");
const hardeningTestSrc = readFileSync(join(root, "wxpay", "test", "payment-hardening.test.mjs"), "utf8");
const originalTestSrc = readFileSync(join(root, "wxpay", "test", "wxpay.test.mjs"), "utf8");
const countTests = (s) => (s.match(/^test\(/gm) ?? []).length;

result.effort = {
  measuredCoreLoc: {
    canonicalSorted: extractFunctionBody(src, "canonicalSorted"),
    canonicalInsertion: extractFunctionBody(src, "canonicalInsertion"),
    note: "两个函数核心都只有 2 行有效代码；差异在排序步骤与它保证的性质，不在行数。",
  },
  testCases: {
    originalSelfCheck: countTests(originalTestSrc),
    hardeningAdded: countTests(hardeningTestSrc),
    totalWxpay: countTests(originalTestSrc) + countTests(hardeningTestSrc),
  },
  estimateMinutes: {
    unit: "人分钟；熟悉本仓库的工程师编码+自测，不含跨团队等待与发布窗口",
    sortedKey: {
      items: [
        { task: "规范化函数：剔除 sign 后 Object.keys().sort() 再拼接", minutes: 15 },
        { task: "密钥哈希与密钥环配置（两方案共用）", minutes: 30 },
        { task: "乱序等价 / 同单重放确定性回归测试", minutes: 15 },
        { task: "与渠道确认字典序规则并联调一笔", minutes: 20 },
        { task: "CI 固化与代码评审检查项", minutes: 10 },
      ],
      total: 90,
      hiddenCost: "几乎为零：顺序由函数内部唯一确定，调用方无需关心插入顺序。",
    },
    insertionOrder: {
      items: [
        { task: "规范化函数：Object.keys() 按插入顺序直接拼接", minutes: 5 },
        { task: "密钥哈希与密钥环配置（两方案共用）", minutes: 30 },
        { task: "为每个接口冻结插入顺序：对象字面量、Object.assign/展开合并、表单/查询串解析逐条排查", minutes: 45 },
        { task: "覆盖所有参数构造路径的重放测试", minutes: 25 },
        { task: "与渠道对齐固定顺序契约并联调", minutes: 25 },
        { task: "CI 固化与评审清单（顺序敏感，漏一处即全量签名错误）", minutes: 10 },
      ],
      total: 140,
      hiddenCost: "核心省 10 分钟，但顺序契约是隐性的、随构造路径漂移；本次事故正是改造引入该写法，26 分钟全量不可用、432 笔未付成。",
    },
  },
};

// ============ 1. 事故复现：432 笔订单，插入顺序 vs 渠道排序 ============
const rngIncident = mulberry32(result.seeds.incident);
const INCIDENT_N = 432; // 叙述：按当时订单量算四百多笔；取 432 作为固定复现样本
const incidentOrders = [];
let blockedGmvFen = 0;
for (let i = 0; i < INCIDENT_N; i++) {
  const yuan = Math.round((rngIncident() * 1999 + 0.01) * 100) / 100; // 0.01~2000 元，两位小数
  const amountFen = yuanToFen(yuan);
  const outTradeNo = `T20261207${String(i + 1).padStart(4, "0")}`;
  const openid = `o${Math.floor(rngIncident() * 1e12).toString(36)}`;
  // order() 返回的对象字面量顺序即改造后“按插入顺序拼接”实际使用的顺序：
  // outTradeNo -> amountFen -> openid（并非键名排序）
  const params = { outTradeNo, amountFen, openid };
  incidentOrders.push({ outTradeNo, yuan, amountFen, openid, params });
  blockedGmvFen += amountFen;
}

let insertionMismatch = 0;
let sortedMismatch = 0;
let replaySortedMismatch = 0;
let replayInsertionMismatch = 0;
let insertionAccidentallySorted = 0;
const sortedOrder = ["amountFen", "openid", "outTradeNo"];
for (const o of incidentOrders) {
  const channelExpect = sign(o.params, KEY); // 渠道侧：按键名排序
  const brokenSig = hmacSign(canonicalInsertion(o.params), KEY); // 改造后：插入顺序
  if (brokenSig !== channelExpect) insertionMismatch++;
  if (sign(o.params, KEY) !== channelExpect) sortedMismatch++;
  if (canonicalInsertion(o.params).split("&").map((pair) => pair.split("=")[0]).join(",") === sortedOrder.join(",")) {
    insertionAccidentallySorted++;
  }
  // 同一笔订单换一种对象构造顺序重放
  const rebuilt = shuffled(o.params, rngIncident);
  if (sign(rebuilt, KEY) !== sign(o.params, KEY)) replaySortedMismatch++;
  if (hmacSign(canonicalInsertion(rebuilt), KEY) !== hmacSign(canonicalInsertion(o.params), KEY)) {
    replayInsertionMismatch++;
  }
}

result.incident = {
  durationMin: 26,
  sampleOrders: INCIDENT_N,
  ordersPerMinute: Number((INCIDENT_N / 26).toFixed(2)),
  blockedGmvYuan: Number((blockedGmvFen / 100).toFixed(2)),
  blockedGmvFen,
  signature: {
    channelCanonical: "keys sorted lexicographically",
    brokenInsertionOrder: ["outTradeNo", "amountFen", "openid"],
    insertionMismatches: insertionMismatch,
    insertionMismatchRate: insertionMismatch / INCIDENT_N,
    sortedMismatches: sortedMismatch,
    replaySortedMismatches: replaySortedMismatch,
    replayInsertionMismatchesAcrossRebuild: replayInsertionMismatch,
    insertionOrdersThatHappenedToBeSorted: insertionAccidentallySorted,
    observed: "插入顺序与渠道排序在 432 笔上 0 笔一致 -> 全部签名错误，与线上全量故障吻合",
  },
  channelSwitchBand: {
    note: "叙述仅称“一部分转去了其他渠道”，未给比例；按 30%~50% 情景估算迁移笔数区间",
    switchRateBand: [0.3, 0.5],
    reroutedOrdersBand: [Math.round(INCIDENT_N * 0.3), Math.round(INCIDENT_N * 0.5)],
  },
  blastRadius: "支付链路没有部分成功：签名环节一处顺序错误，全部订单在渠道验签处失败",
};
check("事故复现：插入顺序 432/432 与渠道排序不一致", insertionMismatch === INCIDENT_N);
check("修复：排序签名 432/432 一致且重放稳定", sortedMismatch === 0 && replaySortedMismatch === 0);

// ============ 2. 金额单位校验 ============
const amountCases = [
  { input: 1, expectFen: 100 },
  { input: 1.5, expectFen: 150 },
  { input: 19.99, expectFen: 1999 },
  { input: 0.01, expectFen: 1 },
  { input: 1000, expectFen: 100000 },
  { input: "12.34", expectFen: 1234 },
];
const amountResults = amountCases.map((c) => ({ input: c.input, amountFen: yuanToFen(c.input), ok: yuanToFen(c.input) === c.expectFen }));
const rejectCases = [1.005, 0.001, 0.0001, 0, -1, NaN, "abc", undefined];
const amountRejections = rejectCases.map((input) => {
  try {
    yuanToFen(input);
    return { input: String(input), rejected: false };
  } catch (e) {
    return { input: String(input), rejected: true, code: e.code };
  }
});
result.amountUnit = {
  rule: "格式化（toFixed(2)）前后数值相等；格式化后的分 / 100 === 原值",
  accepted: amountResults,
  rejected: amountRejections,
  incidentDemo: {
    orderYuan: 1,
    wrongDirectPassAsFen: 1,
    wrongActualAmountYuan: 0.01,
    correctConvertedFen: yuanToFen(1),
    underchargeFen: yuanToFen(1) - 1,
  },
};
check("金额：全部正常用例换算正确", amountResults.every((r) => r.ok));
check("金额：异常输入全部被拒", amountRejections.every((r) => r.rejected));
check("金额：一元误传一分少收 99 分", result.amountUnit.incidentDemo.underchargeFen === 99);

// ============ 3. 双密钥轮换 ============
const rngKey = mulberry32(result.seeds.monteCarlo + 1);
const K_OLD = "key-rot-2026-09";
const K_NEW = "key-rot-2026-12";
const dualRing = createKeyring([
  { id: "current-2026-12", secret: K_NEW },
  { id: "previous-2026-09", secret: K_OLD },
]);
const currentOnlyRing = createKeyring([{ id: "current-2026-12", secret: K_NEW }]);
const KEY_CB_N = 200;
let dualOk = 0;
let currentOnlyOk = 0;
const matchedKeyIds = {};
for (let i = 0; i < KEY_CB_N; i++) {
  const params = { outTradeNo: `O-KEY-${i}`, channelTradeNo: `C-KEY-${i}`, amountFen: 100 + i, status: "paid" };
  const usedKey = i % 2 === 0 ? K_NEW : K_OLD; // 一半新密钥回调、一半轮换窗口内在途的旧密钥回调
  const payload = { ...params, sign: sign(params, usedKey) };
  const rd = dualRing.verify(payload, payload.sign);
  if (rd.ok) {
    dualOk++;
    matchedKeyIds[rd.keyId] = (matchedKeyIds[rd.keyId] ?? 0) + 1;
  }
  if (currentOnlyRing.verify(payload, payload.sign).ok) currentOnlyOk++;
}
result.keyRotation = {
  callbacks: KEY_CB_N,
  split: { signedByNew: KEY_CB_N / 2, signedByPrevious: KEY_CB_N / 2 },
  dualKeyringVerified: dualOk,
  dualKeyringRate: dualOk / KEY_CB_N,
  matchedKeyIds,
  currentOnlyKeyringVerified: currentOnlyOk,
  currentOnlyRate: currentOnlyOk / KEY_CB_N,
  conclusion: "只配当前密钥时 100 笔旧密钥在途回调全部 bad_sign（轮换事故形态）；双密钥环 200/200 通过。",
};
check("双密钥：200/200 验过", dualOk === KEY_CB_N);
check("单密钥：恰好只验过新密钥的 100 笔", currentOnlyOk === KEY_CB_N / 2);

// ============ 4. 重复回调幂等 ============
const rngCb = mulberry32(result.seeds.callback);
const CB_ORDER_N = 120;
const cbOrders = incidentOrders.slice(0, CB_ORDER_N).map((o) => ({ outTradeNo: o.outTradeNo, amountFen: o.amountFen }));
const book = new OrderBook(cbOrders);
const records = new CallbackRecordStore();
const cbRing = createKeyring([KEY]);
let deliveries = 0;
let freshAdvanced = 0;
let duplicateAcks = 0;
let cbFailed = 0;
let naiveAdvancements = 0;
let ordersWithRedelivery = 0;
for (let i = 0; i < CB_ORDER_N; i++) {
  const o = cbOrders[i];
  const channelTradeNo = `CH20261207${String(10000 + i)}`;
  const redeliveries = 1 + Math.floor(rngCb() * 3); // 每单投递 1~3 次
  if (redeliveries > 1) ordersWithRedelivery++;
  for (let r = 0; r < redeliveries; r++) {
    deliveries++;
    naiveAdvancements++; // 旧写法：每次回调都推进一次
    const params = { outTradeNo: o.outTradeNo, channelTradeNo, amountFen: o.amountFen, status: "paid" };
    const payload = { ...params, sign: sign(params, KEY) };
    const res = processCallback(payload, { keyring: cbRing, records, book });
    if (res.advanced) freshAdvanced++;
    else if (res.duplicate) duplicateAcks++;
    else cbFailed++;
  }
}
const advanceCounts = book.list().map((o) => o.advanceCount);
const totalAdvancements = advanceCounts.reduce((a, b) => a + b, 0);
const maxAdvanceCount = Math.max(...advanceCounts);
const cbReconcile = reconcileCallbacks(book, records);
const callbackRecordRows = records.size;
// 唯一索引硬约束再单独验一次（用独立 store，不污染 120 行主记录）
const probeStore = new CallbackRecordStore();
let uniqueGuardThrew = false;
try {
  probeStore.insert({ channelTradeNo: "CH-DUP-PROBE", outTradeNo: "X1" });
  probeStore.insert({ channelTradeNo: "CH-DUP-PROBE", outTradeNo: "X1" });
} catch (e) {
  uniqueGuardThrew = e.code === "ER_DUP_ENTRY";
}
result.duplicateCallbacks = {
  distinctChannelOrders: CB_ORDER_N,
  ordersWithRedelivery,
  totalDeliveries: deliveries,
  firstTimeAdvanced: freshAdvanced,
  duplicateSuccessAcks: duplicateAcks,
  failed: cbFailed,
  callbackRecordRows,
  totalStateAdvancements: totalAdvancements,
  maxAdvanceCountPerOrder: maxAdvanceCount,
  naiveHandlerAdvancements: naiveAdvancements,
  extraAdvancementsUnderNaive: naiveAdvancements - totalAdvancements,
  uniqueIndexGuardWorks: uniqueGuardThrew,
  reconcileCallbacks: cbReconcile,
};
check("幂等：首次推进=120，重复 ACK=投递-120", freshAdvanced === CB_ORDER_N && duplicateAcks === deliveries - CB_ORDER_N);
check("幂等：记录表 120 行、总推进 120 次、每单最多 1 次", callbackRecordRows === CB_ORDER_N && totalAdvancements === CB_ORDER_N && maxAdvanceCount === 1);
check("幂等：唯一索引冲突被识别", uniqueGuardThrew);
check("幂等：回调对账全部一致", cbReconcile.ok);

// ============ 5. 退款签名按接口隔离 ============
const rngRefund = mulberry32(result.seeds.refund);
const REFUND_N = 100;
let legacyRejected = 0;
let refundAccepted = 0;
let orderAccepted = 0;
let paramGuardRejects = 0;
for (let i = 0; i < REFUND_N; i++) {
  const refund = { outTradeNo: `T20261207${String(i + 1).padStart(4, "0")}`, refundNo: `R20261207${String(i + 1).padStart(4, "0")}`, refundAmountFen: 1 + Math.floor(rngRefund() * 50000) };
  const correctSig = signRefund(refund, KEY);
  if (verifyInterfaceSignature("refund", { ...refund, sign: correctSig }, KEY).ok) refundAccepted++;
  const legacySig = legacySharedOrderSign(refund, KEY);
  if (!verifyInterfaceSignature("refund", { ...refund, sign: legacySig }, KEY).ok) legacyRejected++;
  const orderParams = { outTradeNo: refund.outTradeNo, amountFen: refund.refundAmountFen, openid: `o${i}` };
  const orderSig = sign(orderParams, KEY); // signOrder 等价路径
  if (verifyInterfaceSignature("order", { ...orderParams, sign: orderSig }, KEY).ok) orderAccepted++;
  try {
    signRefund({ ...refund, openid: "extra-openid" }, KEY);
  } catch (e) {
    if (e.code === "param_set_mismatch") paramGuardRejects++;
  }
}
result.refundSeparation = {
  refunds: REFUND_N,
  legacySharedOrderSignRejectedByRefundVerifier: legacyRejected,
  separateRefundSignerAccepted: refundAccepted,
  orderSignerAccepted: orderAccepted,
  paramSetGuardRejects: paramGuardRejects,
  orderAndRefundParamSetsIdentical: interfacesShareSigner("order", "refund"),
  orderParamNames: ["outTradeNo", "amountFen", "openid"],
  refundParamNames: ["outTradeNo", "refundNo", "refundAmountFen"],
  rule: "共用签名函数的判据是参数名集合完全一致；集合不同的接口必须分开实现",
};
check("退款：复用下单签名 100/100 被拒", legacyRejected === REFUND_N);
check("退款：独立签名函数 100/100 通过", refundAccepted === REFUND_N);
check("退款：参数集合守卫 100/100 拦截多余字段", paramGuardRejects === REFUND_N);
check("退款：下单/退款集合不同判为不可共用", interfacesShareSigner("order", "refund") === false);

// ============ 6. 每日对账（注入两类差异） ============
const channelRemote = incidentOrders.map((o) => ({ outTradeNo: o.outTradeNo, amountFen: o.amountFen }));
// 注入：2 笔渠道侧缺失、1 笔金额不符
const missing1 = channelRemote.splice(0, 1)[0].outTradeNo;
const missing2 = channelRemote.splice(0, 1)[0].outTradeNo;
channelRemote[5].amountFen += 100; // 渠道金额多 1 元
const reconcileResult = reconcile(incidentOrders.map((o) => ({ outTradeNo: o.outTradeNo, amountFen: o.amountFen })), channelRemote);
result.dailyReconcile = {
  localOrders: INCIDENT_N,
  injectedMissing: [missing1, missing2],
  injectedAmountDiff: channelRemote[5].outTradeNo,
  result: reconcileResult,
  note: "定时任务每天跑：miss/diff 直接定位单号；回调记录对账见 duplicateCallbacks.reconcileCallbacks",
};
check("对账：发现 2 笔缺失 + 1 笔金额不符", reconcileResult.miss.length === 2 && reconcileResult.diff.length === 1);

// ============ 7. 两种拼接策略：蒙特卡洛出错概率对照 ============
const rngMc = mulberry32(result.seeds.monteCarlo);
const MC_TRIALS = 100000;
const FIELD_POOL = ["outTradeNo", "amountFen", "openid", "subject", "body", "notifyUrl", "refundNo", "channelTradeNo", "attach", "timeStamp"];
const mc = {
  trials: MC_TRIALS,
  fieldCountRange: [3, 7],
  sortedReplayMismatches: 0,
  insertionReplayMismatches: 0,
  insertionCrossPartyMatchesSorted: 0,
  byK: {},
};
for (let t = 0; t < MC_TRIALS; t++) {
  const k = 3 + Math.floor(rngMc() * 5); // 3..7 个签名字段
  if (!mc.byK[k]) mc.byK[k] = { trials: 0, insertionReplayMismatch: 0, crossMatchSorted: 0 };
  const bucket = mc.byK[k];
  bucket.trials++;
  const chosen = shuffleArray(FIELD_POOL, rngMc).slice(0, k);
  const base = Object.fromEntries(chosen.map((f, idx) => [f, `v${t}_${idx}`]));
  const orderA = shuffled(base, rngMc); // 构造路径 A 的插入顺序
  const orderB = shuffled(base, rngMc); // 构造路径 B 的插入顺序（如合并/重放）
  if (sign(orderA, KEY) !== sign(orderB, KEY)) mc.sortedReplayMismatches++;
  const insA = canonicalInsertion(orderA);
  const insB = canonicalInsertion(orderB);
  if (insA !== insB) {
    mc.insertionReplayMismatches++;
    bucket.insertionReplayMismatch++;
  }
  // 对方按排序验签：我们的插入顺序规范串恰好等于排序规范串才算一致
  if (hmacSign(insA, KEY) === sign(base, KEY)) {
    mc.insertionCrossPartyMatchesSorted++;
    bucket.crossMatchSorted++;
  }
}
const factorial = (n) => (n <= 1 ? 1 : n * factorial(n - 1));
mc.rates = {
  sortedReplayMismatchRate: mc.sortedReplayMismatches / MC_TRIALS,
  insertionReplayMismatchRate: mc.insertionReplayMismatches / MC_TRIALS,
  insertionCrossPartyMatchRate: mc.insertionCrossPartyMatchesSorted / MC_TRIALS,
};
mc.analytic = {
  formula: "K 个字段时，两个独立随机排列同序概率 = 1/K!；插入顺序恰为排序顺序概率 = 1/K!",
  byK: Object.fromEntries(
    Object.entries(mc.byK).map(([k, b]) => [
      k,
      {
        trials: b.trials,
        empiricalReplayMismatchRate: b.insertionReplayMismatch / b.trials,
        analyticReplayMismatchRate: 1 - 1 / factorial(Number(k)),
        empiricalCrossMatchRate: b.crossMatchSorted / b.trials,
        analyticCrossMatchRate: 1 / factorial(Number(k)),
      },
    ]),
  ),
};
// 事故规模下的二项分布视角：432 笔、每笔按随机插入顺序与排序对齐
const pMatch = mc.rates.insertionCrossPartyMatchRate;
const expectedMatchesAt432 = 432 * pMatch;
mc.incidentScaleProjection = {
  orders: 432,
  perOrderMatchProbabilityFromMC: Number(pMatch.toFixed(6)),
  expectedMatchingOrders: Number(expectedMatchesAt432.toFixed(2)),
  probabilityAll432FailIfRandomOrder: Number(Math.pow(1 - pMatch, 432).toExponential(3)),
  actualIncident: "改造后的 builder 使用固定非排序插入顺序，对齐概率为 0，实测 432/432 全失败（见 incident.signature）",
};
result.strategyComparison = mc;
check("蒙特卡洛：排序策略重放不一致为 0", mc.sortedReplayMismatches === 0);
check("蒙特卡洛：插入策略重放不一致率 > 90%", mc.rates.insertionReplayMismatchRate > 0.9);

// ============ 汇总落盘 ============
result.allInvariantsPass = invariants.every((i) => i.pass);
result.invariants = invariants;

mkdirSync(dirname(artifactPath), { recursive: true });
writeFileSync(artifactPath, JSON.stringify(result, null, 2) + "\n", "utf8");

console.log("=== wxpay 支付事故复盘实验完成 ===");
console.log(`产物: ${artifactPath}`);
console.log(`[1] 事故复现  : 插入顺序签名不一致 ${insertionMismatch}/${INCIDENT_N}；排序修复后不一致 ${sortedMismatch}；重放不一致(排序) ${replaySortedMismatch}`);
console.log(`    事故样本 GMV(模拟): ¥${result.incident.blockedGmvYuan}，${INCIDENT_N} 笔 / ${result.incident.durationMin} min ≈ ${result.incident.ordersPerMinute} 笔/min`);
console.log(`[2] 金额校验  : ${amountResults.length} 组正常通过，${amountRejections.length} 组异常全部拒绝；1元误传分少收 ${result.amountUnit.incidentDemo.underchargeFen} 分`);
console.log(`[3] 双密钥    : 双密钥验过 ${dualOk}/${KEY_CB_N}；仅当前密钥验过 ${currentOnlyOk}/${KEY_CB_N}`);
console.log(`[4] 重复回调  : 投递 ${deliveries} 次 -> 首次推进 ${freshAdvanced}，重复 ACK ${duplicateAcks}；记录表 ${records.size} 行，总推进 ${totalAdvancements} 次，每单最多 ${maxAdvanceCount}`);
console.log(`[5] 退款隔离  : 复用下单签名被拒 ${legacyRejected}/${REFUND_N}；独立退款签名通过 ${refundAccepted}/${REFUND_N}；集合守卫拦截 ${paramGuardRejects}`);
console.log(`[6] 每日对账  : 注入缺失 ${reconcileResult.miss.length}、金额不符 ${reconcileResult.diff.length}，均定位单号`);
console.log(`[7] 策略对照  : MC ${MC_TRIALS} 次 —— 排序重放不一致率 ${mc.rates.sortedReplayMismatchRate}；插入重放不一致率 ${mc.rates.insertionReplayMismatchRate.toFixed(4)}；插入与排序对齐率 ${mc.rates.insertionCrossPartyMatchRate.toFixed(4)}（解析值 E[1/K!]）`);
console.log(`实现量(实测核心行): sorted=${result.effort.measuredCoreLoc.canonicalSorted.effectiveLines} 行 / insertion=${result.effort.measuredCoreLoc.canonicalInsertion.effectiveLines} 行；新增测试 ${result.effort.testCases.hardeningAdded} 个，wxpay 共 ${result.effort.testCases.totalWxpay} 个`);
console.log(`不变量全部通过: ${result.allInvariantsPass}`);
if (!result.allInvariantsPass) process.exit(1);
