
// attribution：服务端渠道归因
//
// 对应渠道分析报表事故的四项修复中的三项：
//   1. 归因只写一次：写之前按会话标识 sessionId 查归因表，已存在则不再插入
//      （旧逻辑先按场景参数写一条、再按来源地址补一条，报表按时间取最新，
//        补写的 direct 记录覆盖了扫码渠道，直接访问虚高到 43%）。
//   2. 场景参数两种格式（query 键值 / 二维码紧凑编码 K1）的解码只保留这一份，
//      客户端只透传原始串，不再各自维护解码规则。
//   4. 报表页面与导出共用 queryChannelReport 同一份查询逻辑，保证口径一致。
// 第 3 项（重算窗口与成本）在 ../recompute/src/recompute.mjs。

export const DIRECT_CHANNEL = "direct";

// 场景参数里表示渠道的键名别名（query 格式与紧凑码共用同一套规则）。
const CHANNEL_KEYS = ["channel", "ch", "c", "渠道"];

// 扫码 URL / 启动参数中承载场景串的键名。
const CARRIER_KEYS = ["scene", "scene_str", "scenestr", "q", "qr", "qrcode", "s", "sc"];

const COMPACT_PREFIX_RE = /^K1[.:]/i;

// 宽松的 URI 分量解码：标准 query 里 '+' 表示空格；畸形 % 转义不抛错，回退原文。
function decodeComponentLoose(value) {
  const withPlus = String(value).replace(/\+/g, " ");
  try {
    return decodeURIComponent(withPlus);
  } catch {
    return withPlus;
  }
}

// 解析 query 字符串为键值对象。同名键以后出现的为准（与客户端旧 scene 行为一致）。
export function parseQueryString(query) {
  const params = {};
  if (query === null || query === undefined || query === "") return params;
  for (const pair of String(query).split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const rawKey = eq < 0 ? pair : pair.slice(0, eq);
    const rawValue = eq < 0 ? "" : pair.slice(eq + 1);
    const key = decodeComponentLoose(rawKey);
    if (!key) continue;
    params[key] = decodeComponentLoose(rawValue);
  }
  return params;
}

// ---------- 紧凑编码 K1：全系统唯一的编解码实现 ----------
//
// 格式："K1." + base64url( UTF-8(规范化 query) )，规范化 query 由 URLSearchParams
// 序列化（键排序由调用方决定，编码本身不依赖顺序之外的规则）。
// 例：encodeCompactScene({ channel: "qr_booth", campaign: "spring" })
//   -> "K1.Y2hhbm5lbD1xcl9ib290aCZjYW1wYWlnbj1zcHJpbmc"
//
// 解码对历史上两份不一致实现产生的变体保持宽容：可带/不带 K1 前缀、
// base64url（-/_、无填充）或标准 base64（+/、带 = 填充）都能解。
// 规则只有这一份；客户端不再有解码器。

export function encodeCompactScene(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    search.append(key, String(value));
  }
  const body = search.toString();
  const b64 = Buffer.from(body, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `K1.${b64}`;
}

function decodeBase64Loose(token) {
  let b64 = String(token)
    .trim()
    .replace(COMPACT_PREFIX_RE, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/\s+/g, "");
  while (b64.length % 4 !== 0) b64 += "=";
  return Buffer.from(b64, "base64").toString("utf8");
}

export function decodeCompactScene(token) {
  const body = decodeBase64Loose(token);
  return parseQueryString(body);
}

// 判断一段原始串是否是紧凑编码（用于格式识别；识别规则也只在服务端）。
export function isCompactToken(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return false;
  if (COMPACT_PREFIX_RE.test(text)) return true;
  // 无前缀时要求整体像 base64url 片段，且解码结果是 k=v&k=v 的键值结构。
  if (text.length < 8 || !/^[A-Za-z0-9_-]+={0,2}$/.test(text)) return false;
  try {
    const body = decodeBase64Loose(text);
    return /^[A-Za-z0-9_%.-]+=([^&]*)(&[A-Za-z0-9_%.-]+=[^&]*)*$/.test(body);
  } catch {
    return false;
  }
}

// 从场景参数对象里取渠道。
export function pickChannel(params = {}) {
  for (const key of CHANNEL_KEYS) {
    const value = params[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      return String(value).trim();
    }
  }
  return null;
}

// 判断裸串是否是 query 键值（没有路径和 '?'，例如 channel=qr&campaign=x）。
function looksLikeQueryString(text) {
  if (!text.includes("=") || /\s/.test(text)) return false;
  return text.split("&").every((pair) => {
    if (!pair) return false;
    const eq = pair.indexOf("=");
    const key = eq < 0 ? pair : pair.slice(0, eq);
    return /^[A-Za-z0-9_%.-]+$/.test(key);
  });
}

// 解析任意来源的原始场景串，返回统一结构：
//   format: 'query' | 'compact' | 'carried-compact' | 'unknown' | 'empty'
//   params: 解码后的键值；channel: 显式渠道（可能为 null）
// 入参可以是完整二维码 URL（pages/x?a=b）、裸 query（a=b&c=d）或紧凑码。
export function parseScene(raw) {
  const text = String(raw ?? "");
  if (text === "") return { format: "empty", params: {}, channel: null, raw: text };

  const qIndex = text.indexOf("?");
  if (qIndex >= 0) {
    const query = text.slice(qIndex + 1);
    const params = parseQueryString(query);
    // query 键值格式里，场景载体参数的值可能本身是紧凑码（微信 scene=K1.xxx）。
    for (const key of CARRIER_KEYS) {
      const carried = params[key];
      if (typeof carried === "string" && isCompactToken(carried)) {
        const compactParams = decodeCompactScene(carried);
        return {
          format: "carried-compact",
          params: { ...params, ...compactParams },
          channel: pickChannel(compactParams) ?? pickChannel(params),
          raw: text,
        };
      }
    }
    return { format: "query", params, channel: pickChannel(params), raw: text };
  }

  // 无 '?'：先认紧凑编码（其 base64 形态不含 &），再认裸 query 键值，最后才是未知。
  if (isCompactToken(text)) {
    const params = decodeCompactScene(text);
    return { format: "compact", params, channel: pickChannel(params), raw: text };
  }
  if (looksLikeQueryString(text)) {
    const params = parseQueryString(text);
    return { format: "query", params, channel: pickChannel(params), raw: text };
  }

  return { format: "unknown", params: {}, channel: null, raw: text };
}

// ---------- 来源地址解析（旧逻辑“按来源地址补一条”的规则，保留为渠道判定的后备） ----------

const REFERRER_RULES = [
  { pattern: /(^|\.)weixin\.qq\.com|wechat|wx\.qq\.com/i, channel: "wechat" },
  { pattern: /(^|\.)qq\.com/i, channel: "qq" },
  { pattern: /(^|\.)weibo\.(com|cn)/i, channel: "weibo" },
  { pattern: /(^|\.)zhihu\.com/i, channel: "zhihu" },
  { pattern: /douyin\.com|iesdouyin|jinritemai/i, channel: "douyin" },
  { pattern: /xiaohongshu\.com|xhslink\.com/i, channel: "xiaohongshu" },
  { pattern: /(^|\.)baidu\.com/i, channel: "baidu" },
  { pattern: /(^|\.)google\./i, channel: "google" },
];

// 来源地址 -> 渠道。空来源（扫码落地页通常没有 referrer）归 direct；
// 有来源但识别不出归 referral，不再一律压成 direct。
export function parseReferrerChannel(referrer) {
  const text = String(referrer ?? "").trim();
  if (!text) return DIRECT_CHANNEL;

  const qIndex = text.indexOf("?");
  const params = parseQueryString(qIndex >= 0 ? text.slice(qIndex + 1) : "");
  const explicit = pickChannel(params) || params.utm_source || params.from || params.source;
  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== "") {
    return String(explicit).trim();
  }
  for (const rule of REFERRER_RULES) {
    if (rule.pattern.test(text)) return rule.channel;
  }
  return "referral";
}

// ---------- 归因表：会话级、幂等、只写一次 ----------

// 内存归因表（生产环境对应归因表，bySession 的键是会话标识，带唯一约束）。
export function createAttributionStore() {
  return {
    bySession: new Map(),
    inserted: 0,
    duplicated: 0,
  };
}

// 写之前先查：判据是这次访问的会话标识是否已经存在。
// 已存在 -> 不写第二条，返回已有记录（旧事故里的“两条并存 + 取最新”从根上不存在了）。
export function recordAttributionOnce(store, record) {
  const sessionId = String(record?.sessionId ?? "");
  if (!sessionId) throw new Error("recordAttributionOnce: sessionId is required");
  const existing = store.bySession.get(sessionId);
  if (existing) {
    store.duplicated += 1;
    return { inserted: false, duplicated: true, record: existing };
  }
  const row = { ...record, sessionId };
  store.bySession.set(sessionId, row);
  store.inserted += 1;
  return { inserted: true, duplicated: false, record: row };
}

export function listRecords(store) {
  return [...store.bySession.values()];
}

// 服务端归因入口：消费客户端上报的访问事件，归并出唯一一条归因记录。
// 渠道优先级：场景参数显式渠道（扫码带着场景参数，可信度最高）
//           > 来源地址渠道 > direct（无场景且无来源）。
export function ingestVisit(store, event = {}) {
  const scene = parseScene(event.sceneRaw);
  const referrerChannel = parseReferrerChannel(event.referrer);
  const hasSceneChannel = scene.channel !== null;
  const channel = hasSceneChannel
    ? scene.channel
    : referrerChannel === DIRECT_CHANNEL
      ? DIRECT_CHANNEL
      : referrerChannel;
  const source = hasSceneChannel ? "scene" : referrerChannel === DIRECT_CHANNEL ? "direct" : "referrer";
  const record = {
    sessionId: String(event.sessionId ?? ""),
    channel,
    source,
    sceneFormat: scene.format,
    sceneRaw: String(event.sceneRaw ?? ""),
    referrer: String(event.referrer ?? ""),
    ts: Number(event.ts ?? Date.now()),
  };
  return recordAttributionOnce(store, record);
}

// ---------- 报表查询：页面与导出共用的同一份逻辑 ----------

function recordsFrom(recordsOrStore) {
  return Array.isArray(recordsOrStore) ? recordsOrStore : listRecords(recordsOrStore);
}

function inWindow(ts, from, to) {
  if (from !== null && from !== undefined && ts < Number(from)) return false;
  if (to !== null && to !== undefined && ts >= Number(to)) return false; // 左闭右开
  return true;
}

export function sharePercent(share) {
  return Math.round(Number(share) * 10000) / 100; // 保留两位小数的百分数
}

// 渠道报表的唯一查询：会话级归因记录（每会话恰好一条）-> 时间窗过滤 -> 渠道分组占比。
// 页面接口、导出接口、校验脚本都应该走这里，不允许各自再写一套分组口径。
export function queryChannelReport(recordsOrStore, opts = {}) {
  const { from = null, to = null } = opts;
  const rows = recordsFrom(recordsOrStore).filter((row) => inWindow(Number(row.ts), from, to));

  const counts = new Map();
  for (const row of rows) {
    const channel = String(row.channel ?? DIRECT_CHANNEL);
    counts.set(channel, (counts.get(channel) ?? 0) + 1);
  }

  const total = rows.length;
  const channels = [...counts.entries()]
    .map(([channel, count]) => ({ channel, count, share: total > 0 ? count / total : 0 }))
    .sort((a, b) => b.count - a.count || a.channel.localeCompare(b.channel));

  const direct = channels.find((item) => item.channel === DIRECT_CHANNEL);
  return {
    total,
    channels,
    directCount: direct?.count ?? 0,
    directShare: direct?.share ?? 0,
    window: { from, to },
  };
}

// 页面口径的视图模型。
export function reportPage(recordsOrStore, opts = {}) {
  const report = queryChannelReport(recordsOrStore, opts);
  return {
    total: report.total,
    directCount: report.directCount,
    directSharePercent: sharePercent(report.directShare),
    rows: report.channels.map((item) => ({
      channel: item.channel,
      visitors: item.count,
      sharePercent: sharePercent(item.share),
    })),
  };
}

export function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// 导出口径：与页面调用同一个 queryChannelReport，只负责把结果渲染成 CSV。
// 带 UTF-8 BOM，Excel 直接打开中文不乱码；行尾 CRLF。
export function reportCsv(recordsOrStore, opts = {}) {
  const report = queryChannelReport(recordsOrStore, opts);
  const lines = ["渠道,访问数,占比"];
  for (const item of report.channels) {
    lines.push([
      csvEscape(item.channel),
      String(item.count),
      `${sharePercent(item.share)}%`,
    ].join(","));
  }
  lines.push([csvEscape("合计"), String(report.total), "100%"].join(","));
  return "\uFEFF" + lines.join("\r\n");
}

// 报表服务：页面与导出两个入口绑定同一个 store、同一份查询。
export function createReportService(store = createAttributionStore()) {
  return {
    store,
    ingest: (event) => ingestVisit(store, event),
    report: (opts) => queryChannelReport(store, opts),
    page: (opts) => reportPage(store, opts),
    csv: (opts) => reportCsv(store, opts),
  };
}
