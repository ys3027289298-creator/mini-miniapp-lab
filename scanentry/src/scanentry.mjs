
// 扫码进入：场景值解析、参数提取、校验、回退
export function scene(qr) {
  const s = String(qr ?? "");
  const i = s.indexOf("?");
  if (i < 0) return { path: s, params: {} };
  const params = {};
  for (const kv of s.slice(i + 1).split("&")) {
    const [k, v = ""] = kv.split("=");
    if (k) params[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return { path: s.slice(0, i), params };
}

// 校验：场景值里的参数可能是伪造的，要能识别来源
export function trusted(params, { required = [] } = {}) {
  const missing = required.filter((k) => params[k] === undefined);
  return { ok: missing.length === 0, missing };
}

// 回退：参数不全时不能白屏，要能落到首页或者提示重新扫
export function fallback(result, home) {
  if (result.ok) return { at: "target" };
  return { at: home ?? "index", reason: "missing_params" };
}

// 客户端上报场景时允许承载场景串的参数名。
// 注意：客户端只负责把扫码拿到的原始串原样上传，不解析“紧凑编码”。
// 紧凑编码的解码规则只在服务端 attribution 模块保留一份，
// 客户端历史上那份与服务端不一致的解码实现已经删除（不要再在这里加回来）。
const SCENE_CARRIER_KEYS = ["scene", "scene_str", "scenestr", "q", "qr", "qrcode", "s", "sc"];

// 从扫码结果 / 启动参数里取出需要上报的原始场景串。
// 支持的入参：
//   - 字符串：wx.scanCode 拿到的 result（可能是带 query 的二维码 URL，也可能是紧凑编码串）
//   - { result } / { scanResult }：扫码 API 的返回对象
//   - { query }：小程序 onLaunch/onShow 的 options.query
// 取到载体参数时返回它的原始值（不做 decode、不识别编码格式）；
// 带 query 的二维码 URL 且没有载体键时，返回整段原始 query（query 键值格式由服务端解析）。
export function extractRawScene(input) {
  if (input == null) return "";
  if (typeof input === "object") {
    if (typeof input.result === "string") return extractRawScene(input.result);
    if (typeof input.scanResult === "string") return extractRawScene(input.scanResult);
    const query = input.query;
    if (query && typeof query === "object") {
      for (const key of SCENE_CARRIER_KEYS) {
        const value = query[key];
        if (value !== undefined && value !== null && String(value) !== "") return String(value);
      }
      return Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${k}=${v}`)
        .join("&");
    }
    if (typeof input.scene === "string") return input.scene;
    return "";
  }

  const text = String(input);
  const qIndex = text.indexOf("?");
  if (qIndex < 0) return text;

  const query = text.slice(qIndex + 1);
  for (const pair of query.split("&")) {
    const eq = pair.indexOf("=");
    const key = eq < 0 ? pair : pair.slice(0, eq);
    if (SCENE_CARRIER_KEYS.includes(key)) {
      return eq < 0 ? "" : pair.slice(eq + 1);
    }
  }
  return query;
}

// 组装发给服务端归因接口的访问事件。
// 契约：sessionId 是这次访问的会话标识（服务端据此幂等，同一会话只写一条归因）；
// sceneRaw 是未经客户端解码的原始场景串；referrer 是来源地址（可能为空）。
export function buildVisitEvent(event = {}) {
  const sessionId = event.sessionId ?? "";
  const referrer = event.referrer ?? "";
  const ts = event.ts ?? Date.now();
  const sceneRaw = event.sceneRaw != null
    ? String(event.sceneRaw)
    : extractRawScene(event.scanResult ?? event.input ?? "");
  return {
    sessionId: String(sessionId),
    sceneRaw,
    referrer: String(referrer),
    ts: Number(ts),
  };
}
