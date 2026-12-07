
// 支付链路：下单、金额单位、签名、回调验签与幂等、退款签名隔离、对账
//
// 支付改造事故对应的五道防线：
// 1. 签名串按参数名排序拼接；签名字段必须在拼接之前排除（哈希对顺序敏感）
// 2. 元转分必须做往返校验：格式化到分后除以 100 等于原值
// 3. 回调验签支持双密钥（当前密钥 + 上一版密钥），轮换窗口内两个都试
// 4. 回调按渠道单号去重，数据库唯一索引兜底；重复投递直接返回成功但不改状态
// 5. 签名函数按接口分开；两个接口能否共用的判据是参数名集合完全一致

import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGN_FIELD = "sign";
// 自检/本地默认密钥。生产环境密钥放在配置中心或 KMS，不进代码库；
// 密钥轮换时通过 createKeyring 同时持有当前密钥与上一版密钥。
export const DEFAULT_SIGN_KEY = "wxpay-lab-default-key";

// ---------------- 2. 金额单位：元 -> 分（带一次往返校验） ----------------

export class AmountUnitError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "AmountUnitError";
    this.code = code;
    this.details = details;
  }
}

/**
 * 元转分。渠道接口要的单位是分，业务金额单位是元，转换只能走这里，
 * 绝不能把元数值直接当分传（一元会被当成一分）。
 *
 * 校验方式（事故复盘明确要求）：
 *   1. 格式化（toFixed(2)）前后的数值相等 —— 输入精度不能超过分；
 *   2. 格式化得到的分除以 100 必须等于原值 —— 转换往返一致。
 * 任一不满足都抛 AmountUnitError，让单位错误在出网前暴露，而不是安静地少收钱。
 */
export function yuanToFen(yuan) {
  const raw = typeof yuan === "string" ? Number(yuan.trim()) : yuan;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new AmountUnitError("amount_not_number", `金额不是合法数值: ${String(yuan)}`, { yuan });
  }
  if (raw <= 0) {
    throw new AmountUnitError("amount_not_positive", `金额必须为正数: ${raw}`, { yuan: raw });
  }
  const formatted = Number(raw.toFixed(2));
  // 校验一：格式化前后数值相等
  if (formatted !== raw) {
    throw new AmountUnitError(
      "amount_precision_loss",
      `金额精度超过分，格式化前后不相等: ${raw} -> ${formatted}`,
      { yuan: raw, formatted },
    );
  }
  const amountFen = Math.round(formatted * 100);
  // 校验二：格式化之后除以一百必须等于原值
  if (!Number.isInteger(amountFen) || amountFen / 100 !== raw) {
    throw new AmountUnitError(
      "amount_roundtrip_failed",
      `元转分往返校验失败: ${raw} -> ${amountFen} -> ${amountFen / 100}`,
      { yuan: raw, amountFen, back: amountFen / 100 },
    );
  }
  return amountFen;
}

// 下单参数：amount 以元传入，内部统一换算成分再出网
export function order(outTradeNo, amountYuan, openid) {
  return { outTradeNo, amountFen: yuanToFen(amountYuan), openid };
}

// ---------------- 1. 签名串规范化（排序 vs 插入顺序） ----------------

/** 剔除不参与签名的字段；排除必须在排序/拼接之前完成。 */
export function signableParams(params, exclude = [SIGN_FIELD]) {
  const blocked = new Set(exclude);
  const out = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    if (blocked.has(k)) continue;
    out[k] = v;
  }
  return out;
}

function joinPairs(entries) {
  return entries.map(([k, v]) => `${k}=${v}`).join("&");
}

/**
 * 正确做法：参数按键名升序排序后拼接。
 * 排序是签名稳定性的根：同一笔订单无论对象以什么顺序构造、重放多少次，
 * 规范串都相同，签名才相同。排序规则固定为键名默认字典序（UTF-16 码元），
 * 与渠道侧约定一致。
 */
export function canonicalSorted(params) {
  const p = signableParams(params);
  return joinPairs(Object.keys(p).sort().map((k) => [k, p[k]]));
}

/**
 * 事故做法：按对象插入顺序拼接。仅用于事故复现与两种方案对照实验，
 * 业务签名代码不得调用——插入顺序随构造路径、合并、展开、查询串解析而变。
 */
export function canonicalInsertion(params) {
  const p = signableParams(params);
  return joinPairs(Object.keys(p).map((k) => [k, p[k]]));
}

/** 密钥哈希：HMAC-SHA256。早期自检版是无密钥的 32 位滚动哈希；
 *  密钥轮换场景要求签名带密钥，故改为 HMAC。 */
export function hmacSign(text, key = DEFAULT_SIGN_KEY) {
  return createHmac("sha256", key).update(text, "utf8").digest("hex");
}

/** 签名比较走常量时间，避免计时侧信道。 */
export function safeEqualSignature(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/** 签名：排序拼接 + 密钥哈希。同一参数重放两次结果必然相同。 */
export function sign(params, key = DEFAULT_SIGN_KEY) {
  return hmacSign(canonicalSorted(params), key);
}

// ---------------- 3. 密钥环：轮换期双密钥验签 ----------------

/**
 * 密钥环。keys 按尝试顺序排列，第一个是当前签名密钥（出站下单用它）；
 * 密钥轮换不能保证两边同时生效时，把上一版密钥放在后面，
 * 回调验签时两个都试一次，任一命中即通过。
 *
 * 入参形态：字符串数组（"secret"）或 { id, secret } 数组。
 */
export function createKeyring(keys) {
  const list = (Array.isArray(keys) ? keys : [keys])
    .filter(Boolean)
    .map((k, i) => (typeof k === "string" ? { id: `key-${i}`, secret: k } : { id: k.id ?? `key-${i}`, secret: k.secret }));
  if (!list.length) throw new Error("createKeyring: 至少需要一个密钥");
  return {
    keys: list,
    current: () => list[0],
    // 出站签名永远用当前密钥
    sign(params) {
      return sign(params, list[0].secret);
    },
    // 入站验签：逐密钥尝试
    verify(params, signature) {
      for (const k of list) {
        if (safeEqualSignature(sign(params, k.secret), signature)) {
          return { ok: true, keyId: k.id };
        }
      }
      return { ok: false, reason: "bad_sign" };
    },
  };
}

/**
 * 旧的单密钥回调入口（默认密钥），保留给模块自检与简单场景。
 * 生产回调入口用 processCallback + createKeyring 支持双密钥。
 */
export function callback(payload) {
  if (!payload || !safeEqualSignature(sign(payload), payload.sign)) {
    return { ok: false, reason: "bad_sign" };
  }
  if (!payload.outTradeNo) return { ok: false, reason: "no_order" };
  return { ok: true, outTradeNo: payload.outTradeNo, amountFen: payload.amountFen };
}

// ---------------- 4. 回调幂等：渠道单号唯一索引 + 去重记录 ----------------

/**
 * 回调记录表 DDL。uk_channel_trade_no 唯一索引是重复投递的最终防线：
 * 即使两个回调处理并发执行，数据库也只允许一条渠道单号记录，
 * 第二个 INSERT 直接报唯一键冲突（ER_DUP_ENTRY）。
 */
export const CALLBACK_RECORD_DDL = `
CREATE TABLE callback_records (
  id               BIGINT       NOT NULL AUTO_INCREMENT,
  channel_trade_no VARCHAR(64)  NOT NULL COMMENT '渠道单号，回调去重键',
  out_trade_no     VARCHAR(64)  NOT NULL COMMENT '商户订单号',
  amount_fen       BIGINT       NULL COMMENT '回调金额（分）',
  matched_key_id   VARCHAR(64)  NULL COMMENT '验签命中的密钥版本',
  received_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uk_channel_trade_no (channel_trade_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
`;

export class DuplicateCallbackError extends Error {
  constructor(channelTradeNo, existing) {
    super(`duplicate callback channelTradeNo=${channelTradeNo}`);
    this.name = "DuplicateCallbackError";
    this.code = "ER_DUP_ENTRY";
    this.channelTradeNo = channelTradeNo;
    this.existing = existing ?? null;
  }
}

/** 内存版回调记录表，行为对齐带 uk_channel_trade_no 唯一索引的数据库表。 */
export class CallbackRecordStore {
  constructor() {
    this.rows = new Map();
  }

  insert(record) {
    const key = record.channelTradeNo;
    if (this.rows.has(key)) {
      throw new DuplicateCallbackError(key, this.rows.get(key));
    }
    const row = { receivedAt: Date.now(), ...record };
    this.rows.set(key, row);
    return row;
  }

  get(channelTradeNo) {
    return this.rows.get(channelTradeNo) ?? null;
  }

  has(channelTradeNo) {
    return this.rows.has(channelTradeNo);
  }

  get size() {
    return this.rows.size;
  }

  list() {
    return [...this.rows.values()];
  }
}

/** 订单状态本：每次状态推进都计数并留事件，“推进了几次”可查可对账。 */
export class OrderBook {
  constructor(orders = []) {
    this.orders = new Map();
    for (const o of orders) {
      this.orders.set(o.outTradeNo, { status: "pending", advanceCount: 0, events: [], ...o });
    }
  }

  get(outTradeNo) {
    return this.orders.get(outTradeNo) ?? null;
  }

  /** 推进一次订单状态并记录来源渠道单号；返回推进后的订单。 */
  advance(outTradeNo, toStatus, meta = {}) {
    const order = this.orders.get(outTradeNo);
    if (!order) throw new Error(`order not found: ${outTradeNo}`);
    const from = order.status;
    order.status = toStatus;
    order.advanceCount += 1;
    order.events.push({ from, to: toStatus, at: Date.now(), ...meta });
    return order;
  }

  list() {
    return [...this.orders.values()];
  }
}

/**
 * 回调处理主流程（防线三、四）：
 *   验签（双密钥逐个试） -> 必填字段 -> 订单/金额核对
 *   -> 按渠道单号写唯一去重记录 -> 首次到达才推进订单并记录推进次数。
 * 重复投递命中唯一索引后：返回 { ok:true, duplicate:true }（对渠道 ACK 成功），
 * 但不写状态、不推进订单。
 */
export function processCallback(payload, deps = {}) {
  const keyring = deps.keyring ?? createKeyring([DEFAULT_SIGN_KEY]);
  const records = deps.records ?? new CallbackRecordStore();
  const book = deps.book ?? null;

  const verified = keyring.verify(payload, payload?.sign);
  if (!verified.ok) return { ok: false, reason: "bad_sign" };

  if (!payload.outTradeNo) return { ok: false, reason: "no_order" };
  if (!payload.channelTradeNo) return { ok: false, reason: "no_channel_trade_no" };

  if (book) {
    const order = book.get(payload.outTradeNo);
    if (!order) return { ok: false, reason: "no_order_in_book" };
    if (payload.amountFen != null && order.amountFen != null && payload.amountFen !== order.amountFen) {
      return { ok: false, reason: "amount_mismatch", outTradeNo: payload.outTradeNo };
    }
  }

  try {
    // 等价于 INSERT INTO callback_records ...；唯一索引冲突会抛 DuplicateCallbackError
    records.insert({
      channelTradeNo: payload.channelTradeNo,
      outTradeNo: payload.outTradeNo,
      amountFen: payload.amountFen ?? null,
      keyId: verified.keyId,
    });
  } catch (e) {
    if (e instanceof DuplicateCallbackError) {
      return { ok: true, duplicate: true, advanced: false, channelTradeNo: payload.channelTradeNo };
    }
    throw e;
  }

  let order = null;
  if (book) {
    order = book.advance(payload.outTradeNo, payload.status === "failed" ? "failed" : "paid", {
      channelTradeNo: payload.channelTradeNo,
      keyId: verified.keyId,
    });
  }

  return {
    ok: true,
    duplicate: false,
    advanced: true,
    keyId: verified.keyId,
    channelTradeNo: payload.channelTradeNo,
    advanceCount: order ? order.advanceCount : null,
  };
}

// ---------------- 5. 退款签名：按接口分开，参数集合一致才能共用 ----------------

/**
 * 各接口参与签名的参数名集合（不含 sign）。
 * 下单参数里有退款没有的字段 openid（付款人标识）；
 * 退款则有自己的 refundNo / refundAmountFen。集合不同，签名函数必须分开。
 */
export const SIGN_INTERFACES = {
  order: { paramNames: ["outTradeNo", "amountFen", "openid"] },
  refund: { paramNames: ["outTradeNo", "refundNo", "refundAmountFen"] },
};

export function sortedParamNames(params) {
  return Object.keys(signableParams(params)).sort();
}

/** 两个参数名集合是否完全一致 —— 这是两个接口能否共用同一个签名函数的唯一判据。 */
export function paramSetsEqual(a, b) {
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.length === sb.length && sa.every((k, i) => k === sb[i]);
}

export function interfacesShareSigner(interfaceA, interfaceB) {
  return paramSetsEqual(SIGN_INTERFACES[interfaceA].paramNames, SIGN_INTERFACES[interfaceB].paramNames);
}

/** 校验实际参数名集合与接口声明完全一致；缺字段/多字段显式报错，不允许默默拼串。 */
export function assertParamSet(interfaceName, params) {
  const spec = SIGN_INTERFACES[interfaceName];
  if (!spec) throw new Error(`unknown sign interface: ${interfaceName}`);
  const actual = sortedParamNames(params);
  const expected = [...spec.paramNames].sort();
  const missing = expected.filter((k) => !actual.includes(k));
  const extra = actual.filter((k) => !expected.includes(k));
  if (missing.length || extra.length) {
    const err = new Error(
      `[${interfaceName}] 签名参数集合不一致: missing=[${missing.join(",")}] extra=[${extra.join(",")}]`,
    );
    err.code = "param_set_mismatch";
    err.interface = interfaceName;
    err.missing = missing;
    err.extra = extra;
    throw err;
  }
  return true;
}

/** 按接口签名：先核对参数名集合，再走统一的排序拼接 + 哈希。 */
export function signForInterface(interfaceName, params, key = DEFAULT_SIGN_KEY) {
  assertParamSet(interfaceName, params);
  return sign(params, key);
}

export const signOrder = (params, key) => signForInterface("order", params, key);
export const signRefund = (params, key) => signForInterface("refund", params, key);

/** 渠道侧按接口验签：用该接口自己的参数集合重算签名并常量时间比较。 */
export function verifyInterfaceSignature(interfaceName, payload, key = DEFAULT_SIGN_KEY) {
  try {
    const expect = signForInterface(interfaceName, payload, key);
    return safeEqualSignature(expect, payload?.sign) ? { ok: true } : { ok: false, reason: "bad_sign" };
  } catch (e) {
    if (e.code === "param_set_mismatch") {
      return { ok: false, reason: "param_set_mismatch", missing: e.missing, extra: e.extra };
    }
    throw e;
  }
}

/**
 * 事故中的错误实现：退款复用了下单签名函数，函数内部按下单参数模板取字段
 * （含退款没有的 openid，又取不到退款专有的 refundNo/refundAmountFen），
 * 拼出的规范串与退款接口永远不同，签名永远对不上。
 * 仅用于事故复现与对照，业务代码禁止使用。
 */
export function legacySharedOrderSign(params, key = DEFAULT_SIGN_KEY) {
  const text = SIGN_INTERFACES.order.paramNames.map((k) => `${k}=${params[k] ?? ""}`).join("&");
  return hmacSign(text, key);
}

// ---------------- 对账（每日定时任务） ----------------

/**
 * 订单对账：本地订单与渠道订单按单号核对缺失与金额不符。
 * 定时任务每天跑；返回的 miss/diff 直接定位到单号。
 */
export function reconcile(local, remote) {
  const miss = local.filter((l) => !remote.some((r) => r.outTradeNo === l.outTradeNo));
  const diff = local.filter((l) => {
    const r = remote.find((x) => x.outTradeNo === l.outTradeNo);
    return r && r.amountFen !== l.amountFen;
  });
  return { ok: !miss.length && !diff.length, miss: miss.map((m) => m.outTradeNo), diff: diff.map((d) => d.outTradeNo) };
}

/**
 * 回调记录对账：订单状态本与 callback_records 交叉核对。
 * - 已支付订单没有回调记录：回调可能丢失，需主动查单/补单；
 * - 有回调记录但订单不存在：脏记录；
 * - 回调金额与订单金额不符：金额异常。
 */
export function reconcileCallbacks(book, records) {
  const orders = book.list();
  const rows = records.list();
  const recordByOrderNo = new Map(rows.map((r) => [r.outTradeNo, r]));

  const missingCallback = [];
  const amountMismatch = [];
  for (const o of orders) {
    const r = recordByOrderNo.get(o.outTradeNo);
    if (o.status === "paid" && !r) missingCallback.push(o.outTradeNo);
    if (r && o.amountFen != null && r.amountFen != null && r.amountFen !== o.amountFen) {
      amountMismatch.push(o.outTradeNo);
    }
  }
  const orderNos = new Set(orders.map((o) => o.outTradeNo));
  const orphanRecords = rows.filter((r) => !orderNos.has(r.outTradeNo)).map((r) => r.channelTradeNo);

  return {
    ok: !missingCallback.length && !amountMismatch.length && !orphanRecords.length,
    missingCallback,
    amountMismatch,
    orphanRecords,
    recordCount: rows.length,
    paidOrderCount: orders.filter((o) => o.status === "paid").length,
  };
}
