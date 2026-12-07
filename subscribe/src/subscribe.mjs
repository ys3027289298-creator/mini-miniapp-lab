
// 订阅消息：授权模板、次数、发送窗口、去重
//
// 线上事故的两条根因对应这里的两组能力：
// 1. 模板被平台下架后无感知 -> 发送前探测模板，失败即标记，运营有视图，校验通过率可统计；
// 2. 一次性授权被当成永久额度 -> 额度每次发送后扣减，归零不准排队，发送前再校验有效期。
// 平台探测与平台发送都以依赖注入的纯函数传入，核心逻辑不碰网络，方便自检和替换真实接口。

// 原有能力：申请授权次数与弹窗去重（契约保持不变，既有自检依赖）
export function canRequest(template, granted, { max = 3 } = {}) {
  if (!template) return { ok: false, reason: "no_template" };
  if ((granted ?? 0) >= max) return { ok: false, reason: "over_limit", max };
  return { ok: true, left: max - (granted ?? 0) };
}

// 发送：订阅消息只能发一次，发过要扣次数，不能重复推
// 注意：这是低阶资格判断，只返回“本次发完后的已用次数”；
// 真正落库的额度扣减走 consumeQuota，带模板探测的完整链路走 dispatch。
export function send(record, payload, now) {
  if ((record.sent ?? 0) >= (record.granted ?? 0)) return { ok: false, reason: "no_quota" };
  if (record.expiresAt && now > record.expiresAt) return { ok: false, reason: "expired" };
  return { ok: true, sent: (record.sent ?? 0) + 1 };
}

// 去重：同一次交互只能弹一次授权框，反复弹会被平台判违规
export function dedupe(popups, key) {
  return { show: !(popups ?? []).includes(key) };
}

// ===== 时间与状态常量 =====
export const HOUR_MS = 3600_000;
export const DAY_MS = 86_400_000;
// 定时巡检的基线周期：每天一遍全量在用模板
export const DAILY_SCAN_INTERVAL_MS = DAY_MS;

export const TEMPLATE_ACTIVE = "active"; // 在用、探测通过
export const TEMPLATE_INVALID = "invalid"; // 探测失败/平台判失效，已标出待运营处理

// 平台返回这些错误码说明模板编号本身失效（下架、删除、编号错误），要按模板失效处理
export const TEMPLATE_INVALID_CODES = new Set([40037, 40038]);

// ===== 授权额度：一次性授权，用掉一次就少一条 =====

// 剩余可发条数 = 授权条数 - 已发条数，下限夹到 0
export function quotaLeft(record) {
  const left = (record?.granted ?? 0) - (record?.sent ?? 0);
  return Math.max(0, left);
}

// 扣减额度：每次平台受理成功后调用，返回新的订阅记录（不可变更新，由调用方回写数据库）
export function consumeQuota(record, count = 1) {
  const used = Math.max(1, Number(count) || 1);
  const sent = (record?.sent ?? 0) + used;
  const next = { ...(record ?? {}), sent };
  next.left = quotaLeft(next);
  return next;
}

// 排队与发送共用的资格闸门：额度先于有效期判断，和 send 的判据一致
export function checkSendable(record, now) {
  if ((record?.sent ?? 0) >= (record?.granted ?? 0)) {
    return { ok: false, reason: "no_quota", left: quotaLeft(record) };
  }
  if (record?.expiresAt && now > record.expiresAt) {
    return { ok: false, reason: "expired", left: quotaLeft(record) };
  }
  return { ok: true, left: quotaLeft(record) };
}

// 额度归零或授权过期后，必须重新走下单授权，不能再排队
export function needsReauthorization(record, now) {
  if (quotaLeft(record) <= 0) return true;
  return Boolean(record?.expiresAt && now > record.expiresAt);
}

// 把一次新的授权结果写回订阅记录：追加可用额度，可顺带刷新有效期
export function grantQuota(record, amount, { now, ttlMs, expiresAt } = {}) {
  const add = Math.max(0, Number(amount) || 0);
  const next = { ...(record ?? {}), granted: (record?.granted ?? 0) + add };
  if (expiresAt !== undefined) next.expiresAt = expiresAt;
  else if (ttlMs != null && now != null) next.expiresAt = now + ttlMs;
  next.left = quotaLeft(next);
  return next;
}

// ===== 模板有效性：编号归一、探测、标记、运营视图 =====

// 模板入参可能是编号字符串，也可能是模板记录表的一行（id / templateId / template_id）
export function templateIdOf(template) {
  if (template == null) return "";
  if (typeof template === "string" || typeof template === "number") return String(template);
  const id = template.id ?? template.templateId ?? template.template_id ?? template.tplId;
  return id == null ? "" : String(id);
}

// 归一化平台探测返回。认三种写法：布尔、{ valid }、平台风格 { errcode, errmsg }
// 返回 { valid, reason, code }，reason 是稳定的英文原因码，细节保留在平台原文里
export function normalizeProbe(raw) {
  if (typeof raw === "boolean") {
    return raw
      ? { valid: true, reason: null }
      : { valid: false, reason: "template_invalid" };
  }
  if (raw == null) return { valid: false, reason: "probe_no_result" };
  if (typeof raw === "string") {
    return { valid: true, reason: null, code: raw };
  }
  if (Object.prototype.hasOwnProperty.call(raw, "valid")) {
    return {
      valid: Boolean(raw.valid),
      reason: raw.valid ? null : String(raw.reason ?? "template_invalid"),
      code: raw.code ?? raw.errcode,
    };
  }
  const code = raw.errcode ?? raw.code;
  if (code === 0 || code === "0") {
    return { valid: true, reason: null, code: 0 };
  }
  if (code != null && TEMPLATE_INVALID_CODES.has(Number(code))) {
    return { valid: false, reason: "template_invalid", code: Number(code), detail: raw.errmsg ?? raw.errMsg };
  }
  if (raw.ok === true || raw.alive === true || raw.exists === true || raw.active === true) {
    return { valid: true, reason: null, code };
  }
  return {
    valid: false,
    reason: String(raw.reason ?? raw.errmsg ?? raw.errMsg ?? (code != null ? `probe_failed_${code}` : "probe_failed")),
    code,
    detail: raw.errmsg ?? raw.errMsg,
  };
}

// 发送前探测单个模板：probe 是注入的平台校验调用 (templateId) => 平台返回
// 探测本身抛错也算一次失败探测，不能让异常把发送链路带崩
export function probeTemplate(template, probe, now = Date.now()) {
  const templateId = templateIdOf(template);
  const at = now;
  if (typeof probe !== "function") {
    return { templateId, valid: false, reason: "probe_missing", at };
  }
  let raw;
  try {
    raw = probe(templateId);
  } catch (error) {
    return { templateId, valid: false, reason: "probe_exception", detail: error?.message ?? String(error), at };
  }
  const result = normalizeProbe(raw);
  return { templateId, at, ...result };
}

// 模板行是否已被标记失效（兼容多种状态字段写法）
export function isInvalidTemplate(template) {
  if (!template || typeof template !== "object") return false;
  const status = String(template.status ?? "").toLowerCase();
  if ([TEMPLATE_INVALID, "disabled", "offline", "removed", "delisted"].includes(status)) return true;
  if (template.valid === false || template.enabled === false || template.disabled === true) return true;
  return false;
}

// 在用模板：没被探测标失效、也没被归档/删除，定时任务扫的就是这批
export function activeTemplates(templates) {
  return (Array.isArray(templates) ? templates : []).filter((t) => {
    const status = String(t?.status ?? "").toLowerCase();
    return !isInvalidTemplate(t) && !["archived", "deleted"].includes(status);
  });
}

// 运营视图：所有被标出来的失效模板，运营据此换模板或下架通知入口
export function invalidTemplates(templates) {
  return (Array.isArray(templates) ? templates : []).filter(isInvalidTemplate).map((t) => ({ ...t }));
}

// 把一次探测结果写回模板表（不可变更新，按模板编号 upsert）
// 失败置 invalid 并记 markedAt/reason/failCount；恢复通过则回到 active
export function applyCheck(templates, check, now = Date.now()) {
  const list = Array.isArray(templates) ? templates : [];
  const id = check?.templateId ?? templateIdOf(check?.template);
  if (!id) return list.slice();
  const at = check.at ?? now;
  const index = list.findIndex((t) => templateIdOf(t) === id);

  if (index === -1) {
    const row = check.valid
      ? { id, status: TEMPLATE_ACTIVE, lastCheckedAt: at, lastOkAt: at }
      : {
          id,
          status: TEMPLATE_INVALID,
          reason: check.reason ?? "template_invalid",
          ...(check.code != null ? { code: check.code } : {}),
          markedAt: at,
          lastCheckedAt: at,
          failCount: 1,
        };
    return [...list, row];
  }

  const previous = list[index];
  const next = { ...previous, lastCheckedAt: at };
  if (check.valid) {
    next.status = TEMPLATE_ACTIVE;
    next.lastOkAt = at;
    next.reason = null;
    next.code = null;
  } else {
    next.status = TEMPLATE_INVALID;
    next.reason = check.reason ?? previous.reason ?? "template_invalid";
    if (check.code != null) next.code = check.code;
    next.markedAt = previous.markedAt ?? at;
    next.failCount = (previous.failCount ?? 0) + 1;
  }
  const out = list.slice();
  out[index] = next;
  return out;
}

// 显式标记一个模板失效（平台发送时返回模板类错误、或巡检确认下架时用）
export function markInvalid(templates, templateId, reason = "template_invalid", now = Date.now(), meta = {}) {
  return applyCheck(
    templates,
    { templateId: templateIdOf(templateId), valid: false, reason, code: meta.code, at: now },
    now,
  );
}

// ===== 校验通过率：发送前校验必须能被统计出来 =====

// 通过率式子：通过数 / 校验总数；一次都没校验时记 0，避免除出 NaN
export function passRate(passed, total) {
  const t = Number(total) || 0;
  if (t <= 0) return 0;
  return (Number(passed) || 0) / t;
}

// 一条校验记录是否通过：probeTemplate 的产物带 valid 布尔，也接受裸布尔
export function checkIsValid(check) {
  if (typeof check === "boolean") return check;
  return check?.valid === true;
}

// 对一批发送前探测/巡检结果做统计：{ total, passed, failed, passRate }
export function validationStats(checks) {
  const list = Array.isArray(checks) ? checks : [];
  const total = list.length;
  const passed = list.filter(checkIsValid).length;
  return { total, passed, failed: total - passed, passRate: passRate(passed, total) };
}

// 长期运行的服务用累计器把每次发送前校验喂进来，随时取通过率
export function createValidationMetrics() {
  const checks = [];
  return {
    record(check) {
      checks.push(check);
      return checks.length;
    },
    records: () => checks.slice(),
    stats: () => validationStats(checks),
    reset() {
      checks.length = 0;
    },
  };
}

// ===== 排队：闸门不过就不进队，从源头杜绝空请求 =====

// 入队前检查：模板编号齐全、模板没被标记失效、授权还有额度且未过期
// 拒绝时返回原队列引用（调用方不应把任务排进去）；通过时返回新队列
export function enqueue(queue, job, options = {}) {
  const list = Array.isArray(queue) ? queue : [];
  const now = options.now ?? Date.now();
  const templateId = templateIdOf(job?.template);

  if (!job || templateId === "") {
    return { ok: false, reason: "no_template", queue: list };
  }
  if (Array.isArray(options.templates)) {
    const known = options.templates.find((t) => templateIdOf(t) === templateId);
    if (isInvalidTemplate(known)) {
      return { ok: false, reason: "template_invalid", templateId, queue: list };
    }
  }
  const gate = checkSendable(job.record, now);
  if (!gate.ok) {
    return { ok: false, reason: gate.reason, templateId, left: gate.left, queue: list };
  }
  const item = { ...job, queuedAt: now };
  return { ok: true, queue: [...list, item], job: item, templateId, left: gate.left };
}

// 归一化平台发送返回：errcode 0 为受理成功；40037 一类按模板失效处理
export function normalizeSendResult(raw) {
  if (typeof raw === "boolean") {
    return { ok: raw, reason: raw ? null : "send_failed", templateInvalid: false };
  }
  if (raw == null) return { ok: false, reason: "send_no_result", templateInvalid: false };
  const code = raw.errcode ?? raw.code;
  if (code != null && code !== 0 && code !== "0") {
    const templateInvalid = TEMPLATE_INVALID_CODES.has(Number(code)) || raw.templateInvalid === true;
    return {
      ok: false,
      code,
      reason: templateInvalid ? "template_invalid" : String(raw.reason ?? raw.errmsg ?? raw.errMsg ?? `send_failed_${code}`),
      templateInvalid,
      detail: raw.errmsg ?? raw.errMsg,
    };
  }
  if (Object.prototype.hasOwnProperty.call(raw, "ok")) {
    return {
      ok: Boolean(raw.ok),
      code,
      reason: raw.ok ? null : String(raw.reason ?? "send_failed"),
      templateInvalid: raw.templateInvalid === true,
    };
  }
  return { ok: true, code: code ?? 0, reason: null, templateInvalid: false };
}

// 单条发送的完整硬化链路：
// 探测模板 -> 额度/有效期闸门 -> 调平台发送 -> 平台受理成功才扣额度
// 任何一关不过都不会调用平台发送，返回里带 stage 标明卡在哪一环
export function dispatch(job, deps = {}) {
  const now = deps.now ?? Date.now();
  const templateId = templateIdOf(job?.template);
  if (templateId === "") return { ok: false, stage: "template", reason: "no_template" };
  if (typeof deps.probe !== "function") {
    return { ok: false, stage: "template_check", reason: "probe_missing", templateId };
  }

  // 第一关：发送前探测模板有效性，结果同时进通过率统计
  const check = probeTemplate(job.template, deps.probe, now);
  if (!check.valid) {
    return {
      ok: false,
      stage: "template_check",
      reason: "template_invalid",
      check,
      mark: { templateId, status: TEMPLATE_INVALID, reason: check.reason, code: check.code, at: now },
    };
  }

  // 第二关：一次性额度与有效期（入队时查过一次，发送前再查，防止排队期间额度被别的消息用掉）
  const gate = checkSendable(job.record, now);
  if (!gate.ok) {
    return { ok: false, stage: "quota", reason: gate.reason, check, templateId };
  }

  if (typeof deps.send !== "function") {
    return { ok: false, stage: "platform_send", reason: "send_missing", check, templateId };
  }

  // 前面都通过才构造并发出请求——这就是“不会再发空请求”
  const request = {
    templateId,
    data: job.payload ?? {},
    ...(job.to !== undefined ? { touser: job.to } : {}),
  };

  let raw;
  try {
    raw = deps.send(request);
  } catch (error) {
    return { ok: false, stage: "platform_send", reason: "platform_exception", check, request, error: error?.message ?? String(error) };
  }
  const response = normalizeSendResult(raw);
  if (!response.ok) {
    // 平台以模板类错误拒绝（探测与发送之间模板被下架）：标出模板，且不扣额度——消息没被受理
    if (response.templateInvalid) {
      return {
        ok: false,
        stage: "platform_send",
        reason: "template_invalid",
        check,
        request,
        response,
        mark: { templateId, status: TEMPLATE_INVALID, reason: response.reason, code: response.code, at: now },
      };
    }
    return { ok: false, stage: "platform_send", reason: response.reason, check, request, response };
  }

  // 平台受理成功：扣减一次性额度，返回新记录供调用方回写订阅表
  const record = consumeQuota(job.record, 1);
  return { ok: true, stage: "sent", check, request, response, record, left: record.left };
}

// 批量排空队列：逐条走 dispatch，汇总通过率、模板表更新与额度回写
// deps.templates 传入当前模板表时，返回的 templates 是应用了全部探测结果的新表
export function flushQueue(queue, deps = {}) {
  const jobs = Array.isArray(queue) ? queue : [];
  const now = deps.now ?? Date.now();
  let templates = Array.isArray(deps.templates) ? deps.templates.slice() : [];

  const results = [];
  const checks = [];
  const recordUpdates = [];
  let sent = 0;
  let failed = 0;

  jobs.forEach((job, index) => {
    const result = dispatch(job, { ...deps, now });
    results.push({ index, jobId: job?.id ?? null, ...result });
    if (result.check) checks.push(result.check);
    if (result.check) templates = applyCheck(templates, result.check, now);
    // 探测通过但平台发送时判模板失效的，补一次标记
    if (result.mark && result.stage === "platform_send") {
      templates = markInvalid(templates, result.mark.templateId, result.mark.reason, now, { code: result.mark.code });
    }
    if (result.ok) {
      sent += 1;
      recordUpdates.push({ jobId: job?.id ?? null, templateId: result.templateId ?? templateIdOf(job?.template), record: result.record });
    } else {
      failed += 1;
    }
  });

  const stats = validationStats(checks);
  return {
    processed: jobs.length,
    sent,
    failed,
    results,
    checks,
    stats,
    templates,
    marked: invalidTemplates(templates),
    recordUpdates,
  };
}

// ===== 定时巡检：每天扫一遍所有在用模板，周期随模板变更频率定出 =====

// 变更频率档位 -> 建议探测周期。变更越频繁扫得越密；low 也只是在每日全量之外的复核节奏
export const FREQUENCY_TIERS = {
  low: 7 * DAY_MS, // 几乎不变：每周复核
  normal: DAY_MS, // 常规：每天（与全量巡检一致）
  daily: DAY_MS,
  medium: 6 * HOUR_MS, // 经常变更：每 6 小时
  high: HOUR_MS, // 频繁变更：每小时
};

// 周期由模板变更频率定出：
// - 字符串档位 low/normal/medium/high 直接映射；
// - 数字按“日均变更次数”处理：周期 = 一天 / max(1, 变更次数)，夹在 [minMs, 基线]；
// - 缺省或无法识别时回落到每日基线。
export function scanInterval(frequency, { baseMs = DAY_MS, minMs = HOUR_MS } = {}) {
  if (frequency === null || frequency === undefined || frequency === "") return baseMs;
  if (typeof frequency === "string") {
    return FREQUENCY_TIERS[frequency.trim().toLowerCase()] ?? baseMs;
  }
  if (typeof frequency === "number" && Number.isFinite(frequency) && frequency > 0) {
    const interval = baseMs / Math.max(1, frequency);
    return Math.max(minMs, Math.min(baseMs, Math.round(interval)));
  }
  return baseMs;
}

// 给定上次扫描时间，算下一次该扫的时间戳
export function nextScanAt(lastScanAt, frequency, options) {
  if (lastScanAt === null || lastScanAt === undefined) return null;
  return lastScanAt + scanInterval(frequency, options);
}

// 调度门：到点才执行，判据与 versioncheck.prompt 的“间隔到了才提示”一致
export function shouldScan(lastScanAt, now, intervalMs = DAILY_SCAN_INTERVAL_MS) {
  if (lastScanAt === null || lastScanAt === undefined) return { due: true, reason: "never_scanned", elapsed: null, intervalMs };
  const elapsed = now - lastScanAt;
  return { due: elapsed >= intervalMs, elapsed, intervalMs };
}

// 巡检任务体：扫描全部在用模板，逐个探测，把失败模板标出，产出通过率
// probe 同样是注入的平台校验调用；返回报告可直接落日志或发给运营
export function scanTemplates(templates, probe, now = Date.now()) {
  const all = Array.isArray(templates) ? templates : [];
  const inUse = activeTemplates(all);
  const checks = inUse.map((template) => probeTemplate(template, probe, now));

  let registry = all;
  for (const check of checks) registry = applyCheck(registry, check, now);

  const stats = validationStats(checks);
  return {
    at: now,
    scanned: checks.length,
    checks,
    stats,
    templates: registry,
    marked: invalidTemplates(registry),
    ok: stats.failed === 0,
  };
}

// 构造“每天扫一遍”的定时任务描述：cron 给调度器（crontab/平台定时）用，run 是任务体
// 生产里把它挂到每日 03:17（避开整点）的 cron 或平台定时触发器上即可
export function createDailyScanTask({ templates = [], probe, now, cron = "17 3 * * *", intervalMs = DAILY_SCAN_INTERVAL_MS } = {}) {
  if (typeof probe !== "function") {
    throw new Error("createDailyScanTask 需要注入 probe(templateId) 平台校验调用");
  }
  const task = {
    name: "subscribe-template-daily-scan",
    cron,
    intervalMs,
    timezone: "Asia/Shanghai",
    lastRunAt: null,
    lastReport: null,
    run(runNow) {
      const at = runNow ?? (typeof now === "function" ? now() : now) ?? Date.now();
      const report = scanTemplates(templates, probe, at);
      task.lastRunAt = at;
      task.lastReport = report;
      return report;
    },
  };
  return task;
}
