
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canRequest,
  send,
  dedupe,
  DAY_MS,
  HOUR_MS,
  DAILY_SCAN_INTERVAL_MS,
  TEMPLATE_INVALID,
  quotaLeft,
  consumeQuota,
  checkSendable,
  needsReauthorization,
  grantQuota,
  templateIdOf,
  normalizeProbe,
  probeTemplate,
  isInvalidTemplate,
  activeTemplates,
  invalidTemplates,
  applyCheck,
  markInvalid,
  passRate,
  validationStats,
  createValidationMetrics,
  enqueue,
  normalizeSendResult,
  dispatch,
  flushQueue,
  scanInterval,
  nextScanAt,
  shouldScan,
  scanTemplates,
  createDailyScanTask,
} from '../src/subscribe.mjs';

const T0 = 1_700_000_000_000;

// 构造一个按编号返回探测结果的假平台
function fakeProbe(table) {
  const calls = [];
  const probe = (id) => {
    calls.push(id);
    return table[id];
  };
  return { probe, calls };
}

// 构造一个记录发送请求并返回固定结果的假平台发送接口
function fakeSender(result = { errcode: 0, errmsg: 'ok' }) {
  const calls = [];
  const send = (request) => {
    calls.push(request);
    return typeof result === 'function' ? result(request, calls.length) : result;
  };
  return { send, calls };
}

// ===== 原有契约不被破坏 =====
test('原有 canRequest/send/dedupe 行为保持', () => {
  assert.equal(canRequest('t', 0).ok, true);
  assert.equal(canRequest('', 0).reason, 'no_template');
  assert.equal(canRequest('t', 3, { max: 3 }).reason, 'over_limit');
  assert.equal(canRequest('t', 1, { max: 3 }).left, 2);
  assert.equal(send({ granted: 1, sent: 0 }, {}, 0).ok, true);
  assert.equal(send({ granted: 1, sent: 1 }, {}, 0).reason, 'no_quota');
  assert.equal(send({ granted: 1, sent: 0, expiresAt: 10 }, {}, 100).reason, 'expired');
  assert.equal(dedupe([], 'k').show, true);
  assert.equal(dedupe(['k'], 'k').show, false);
});

// ===== 额度扣减 =====
test('剩余额度 = 授权 - 已发，不为负', () => {
  assert.equal(quotaLeft({ granted: 3, sent: 1 }), 2);
  assert.equal(quotaLeft({ granted: 1, sent: 5 }), 0);
  assert.equal(quotaLeft({}), 0);
});

test('consumeQuota 每次扣一条并返回新记录，不改原记录', () => {
  const record = { granted: 2, sent: 0 };
  const next = consumeQuota(record);
  assert.equal(next.sent, 1);
  assert.equal(next.left, 1);
  assert.equal(record.sent, 0);
  const again = consumeQuota(next);
  assert.equal(again.sent, 2);
  assert.equal(again.left, 0);
});

test('checkSendable 额度、过期闸门与原因码', () => {
  assert.deepEqual(checkSendable({ granted: 1, sent: 0 }, T0), { ok: true, left: 1 });
  assert.equal(checkSendable({ granted: 1, sent: 1 }, T0).reason, 'no_quota');
  assert.equal(checkSendable({ granted: 1, sent: 0, expiresAt: T0 + 10 }, T0 + 20).reason, 'expired');
  // 额度耗尽优先于过期
  assert.equal(checkSendable({ granted: 1, sent: 1, expiresAt: 1 }, 100).reason, 'no_quota');
});

test('额度归零或过期需要重新授权', () => {
  assert.equal(needsReauthorization({ granted: 1, sent: 1 }, T0), true);
  assert.equal(needsReauthorization({ granted: 3, sent: 1 }, T0), false);
  assert.equal(needsReauthorization({ granted: 1, sent: 0, expiresAt: T0 }, T0 + 1), true);
});

test('新授权结果回写：追加额度并刷新有效期', () => {
  const record = { granted: 1, sent: 1 };
  const renewed = grantQuota(record, 1, { now: T0, ttlMs: DAY_MS });
  assert.equal(renewed.granted, 2);
  assert.equal(renewed.sent, 1);
  assert.equal(renewed.left, 1);
  assert.equal(renewed.expiresAt, T0 + DAY_MS);
  assert.equal(record.granted, 1);
});

// ===== 模板探测与归一化 =====
test('templateIdOf 兼容字符串与多种行字段', () => {
  assert.equal(templateIdOf('T1'), 'T1');
  assert.equal(templateIdOf(123), '123');
  assert.equal(templateIdOf({ id: 'a' }), 'a');
  assert.equal(templateIdOf({ templateId: 'b' }), 'b');
  assert.equal(templateIdOf({ template_id: 'c' }), 'c');
  assert.equal(templateIdOf(null), '');
});

test('normalizeProbe 认布尔、valid 对象和平台 errcode', () => {
  assert.equal(normalizeProbe(true).valid, true);
  assert.equal(normalizeProbe(false).valid, false);
  assert.equal(normalizeProbe({ valid: true }).valid, true);
  assert.equal(normalizeProbe({ valid: false, reason: 'gone' }).reason, 'gone');
  assert.equal(normalizeProbe({ errcode: 0, errmsg: 'ok' }).valid, true);
  const bad = normalizeProbe({ errcode: 40037, errmsg: 'invalid template_id' });
  assert.equal(bad.valid, false);
  assert.equal(bad.reason, 'template_invalid');
  assert.equal(bad.code, 40037);
  assert.equal(normalizeProbe({ errcode: 45009 }).valid, false);
  assert.equal(normalizeProbe(null).reason, 'probe_no_result');
});

test('probeTemplate 用模板编号调注入的探测函数并带时间戳', () => {
  const { probe, calls } = fakeProbe({ TPL_SHIP: { errcode: 0 } });
  const check = probeTemplate({ id: 'TPL_SHIP' }, probe, T0);
  assert.deepEqual(calls, ['TPL_SHIP']);
  assert.equal(check.templateId, 'TPL_SHIP');
  assert.equal(check.valid, true);
  assert.equal(check.at, T0);
});

test('探测函数抛错被收成失败探测而不是炸链路', () => {
  const check = probeTemplate('T', () => { throw new Error('network down'); }, T0);
  assert.equal(check.valid, false);
  assert.equal(check.reason, 'probe_exception');
  assert.match(check.detail, /network down/);
});

test('没有注入探测函数时返回 probe_missing', () => {
  assert.equal(probeTemplate('T', undefined, T0).reason, 'probe_missing');
});

// ===== 标记与运营视图 =====
test('探测失败的模板被标成 invalid 并记录原因和时间', () => {
  const registry = [{ id: 'TPL_SHIP', status: 'active' }];
  const next = applyCheck(registry, { templateId: 'TPL_SHIP', valid: false, reason: 'template_invalid', code: 40037 }, T0);
  assert.equal(next[0].status, TEMPLATE_INVALID);
  assert.equal(next[0].reason, 'template_invalid');
  assert.equal(next[0].code, 40037);
  assert.equal(next[0].markedAt, T0);
  assert.equal(next[0].failCount, 1);
  assert.equal(registry[0].status, 'active'); // 不可变
});

test('重复探测失败累加 failCount，恢复通过回到 active', () => {
  let registry = [{ id: 'T', status: 'active' }];
  registry = applyCheck(registry, { templateId: 'T', valid: false }, T0);
  registry = applyCheck(registry, { templateId: 'T', valid: false }, T0 + 1);
  assert.equal(registry[0].failCount, 2);
  assert.equal(registry[0].markedAt, T0);
  registry = applyCheck(registry, { templateId: 'T', valid: true }, T0 + 2);
  assert.equal(registry[0].status, 'active');
  assert.equal(registry[0].reason, null);
  assert.equal(registry[0].failCount, 2); // 历史保留
});

test('applyCheck 遇到登记表里没有的模板会 upsert', () => {
  const next = applyCheck([], { templateId: 'NEW', valid: true }, T0);
  assert.equal(next.length, 1);
  assert.equal(next[0].id, 'NEW');
  assert.equal(next[0].status, 'active');
});

test('运营视图列出所有被标出的模板，在用列表排除失效与归档', () => {
  const templates = [
    { id: 'A', status: 'active' },
    { id: 'B', status: 'invalid', reason: 'template_invalid' },
    { id: 'C', status: 'disabled' },
    { id: 'D', valid: false },
    { id: 'E', status: 'archived' },
  ];
  const flagged = invalidTemplates(templates).map((t) => t.id).sort();
  assert.deepEqual(flagged, ['B', 'C', 'D']);
  assert.deepEqual(activeTemplates(templates).map((t) => t.id), ['A']);
  assert.equal(isInvalidTemplate({ status: 'delisted' }), true);
  assert.equal(isInvalidTemplate({ enabled: false }), true);
  assert.equal(markInvalid([{ id: 'X' }], 'X', 'gone', T0)[0].status, 'invalid');
});

// ===== 通过率统计 =====
test('passRate 就是 通过数/总数，空样本为 0', () => {
  assert.equal(passRate(3, 4), 0.75);
  assert.equal(passRate(0, 0), 0);
  assert.equal(passRate(1, 0), 0);
});

test('validationStats 汇总通过/失败/通过率', () => {
  const checks = [
    { templateId: 'a', valid: true },
    { templateId: 'b', valid: false },
    { templateId: 'c', valid: true },
    true,
  ];
  const stats = validationStats(checks);
  assert.equal(stats.total, 4);
  assert.equal(stats.passed, 3);
  assert.equal(stats.failed, 1);
  assert.equal(stats.passRate, 0.75);
  assert.deepEqual(validationStats([]), { total: 0, passed: 0, failed: 0, passRate: 0 });
});

test('校验累计器可跨批次统计', () => {
  const metrics = createValidationMetrics();
  metrics.record({ valid: true });
  metrics.record({ valid: false });
  assert.equal(metrics.stats().total, 2);
  assert.equal(metrics.stats().passRate, 0.5);
  metrics.reset();
  assert.equal(metrics.stats().total, 0);
});

// ===== 排队闸门 =====
test('enqueue 合格任务入队并返回新队列', () => {
  const queue = [];
  const job = { id: 'o1', template: 'T1', record: { granted: 1, sent: 0 }, payload: { x: 1 } };
  const r = enqueue(queue, job, { now: T0 });
  assert.equal(r.ok, true);
  assert.equal(r.queue.length, 1);
  assert.equal(r.queue[0].id, 'o1');
  assert.equal(r.queue[0].queuedAt, T0);
  assert.equal(queue.length, 0); // 不改原队列
});

test('额度为零的任务排不进去，原因 no_quota', () => {
  const queue = [{ id: 'old' }];
  const r = enqueue(queue, { template: 'T1', record: { granted: 1, sent: 1 } }, { now: T0 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_quota');
  assert.equal(r.queue, queue); // 原队列引用，没有追加
  assert.equal(r.queue.length, 1);
});

test('过期任务排不进去', () => {
  const r = enqueue([], { template: 'T1', record: { granted: 1, sent: 0, expiresAt: T0 } }, { now: T0 + 1 });
  assert.equal(r.reason, 'expired');
});

test('模板编号缺失被拒', () => {
  assert.equal(enqueue([], { template: '', record: { granted: 1, sent: 0 } }).reason, 'no_template');
  assert.equal(enqueue([], null).reason, 'no_template');
});

test('登记表里已被标记失效的模板直接拒排', () => {
  const templates = [{ id: 'T_DEAD', status: 'invalid' }];
  const r = enqueue([], { template: 'T_DEAD', record: { granted: 1, sent: 0 } }, { now: T0, templates });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'template_invalid');
});

// ===== 发送管线 =====
test('dispatch 全链路成功：探测通过才发，受理后扣额度', () => {
  const { probe, calls: probeCalls } = fakeProbe({ T_SHIP: { errcode: 0 } });
  const sender = fakeSender({ errcode: 0 });
  const record = { granted: 1, sent: 0 };
  const r = dispatch(
    { id: 'o1', template: 'T_SHIP', to: 'openid-1', payload: { orderNo: 'O1' }, record },
    { probe, send: sender.send, now: T0 },
  );
  assert.equal(r.ok, true);
  assert.equal(r.stage, 'sent');
  assert.deepEqual(probeCalls, ['T_SHIP']);
  assert.equal(sender.calls.length, 1);
  assert.equal(sender.calls[0].templateId, 'T_SHIP');
  assert.equal(sender.calls[0].touser, 'openid-1');
  assert.deepEqual(sender.calls[0].data, { orderNo: 'O1' });
  assert.equal(r.record.sent, 1);
  assert.equal(r.record.left, 0);
  assert.equal(record.sent, 0); // 入参记录不被原地改
});

test('探测失败：不调平台发送，返回标记指令', () => {
  const { probe } = fakeProbe({ T_DEAD: { errcode: 40037, errmsg: 'template removed' } });
  const sender = fakeSender();
  const r = dispatch(
    { template: 'T_DEAD', record: { granted: 2, sent: 0 } },
    { probe, send: sender.send, now: T0 },
  );
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'template_check');
  assert.equal(r.reason, 'template_invalid');
  assert.equal(r.mark.status, TEMPLATE_INVALID);
  assert.equal(r.check.valid, false);
  assert.equal(sender.calls.length, 0); // 关键：没有空请求
});

test('额度耗尽：探测通过但闸门拦住，不发请求', () => {
  const { probe } = fakeProbe({ T: { valid: true } });
  const sender = fakeSender();
  const r = dispatch({ template: 'T', record: { granted: 1, sent: 1 } }, { probe, send: sender.send, now: T0 });
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'quota');
  assert.equal(r.reason, 'no_quota');
  assert.equal(sender.calls.length, 0);
});

test('平台发送返回模板失效码：标记模板且不扣额度', () => {
  const { probe } = fakeProbe({ T: { errcode: 0 } }); // 探测时还活着
  const sender = fakeSender({ errcode: 40037, errmsg: 'invalid template_id' }); // 发送时已下架
  const record = { granted: 1, sent: 0 };
  const r = dispatch({ template: 'T', record }, { probe, send: sender.send, now: T0 });
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'platform_send');
  assert.equal(r.reason, 'template_invalid');
  assert.equal(r.mark.templateId, 'T');
  assert.equal(record.sent, 0); // 未受理不扣一次性额度
});

test('平台普通错误与发送抛错都不扣额度', () => {
  const { probe } = fakeProbe({ T: { valid: true } });
  const r1 = dispatch({ template: 'T', record: { granted: 1, sent: 0 } }, {
    probe,
    send: () => ({ errcode: 45009, errmsg: 'rate limit' }),
    now: T0,
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'rate limit'); // 保留平台 errmsg
  assert.equal(r1.response.code, 45009);
  const r2 = dispatch({ template: 'T', record: { granted: 1, sent: 0 } }, {
    probe,
    send: () => { throw new Error('socket hang up'); },
    now: T0,
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'platform_exception');
  assert.match(r2.error, /socket hang up/);
});

test('同一条一次性额度成功发过一次后，再发被额度闸门挡住', () => {
  const { probe } = fakeProbe({ T: { valid: true } });
  const sender = fakeSender();
  const record = { granted: 1, sent: 0 };
  const first = dispatch({ template: 'T', record }, { probe, send: sender.send, now: T0 });
  assert.equal(first.ok, true);
  const second = dispatch({ template: 'T', record: first.record }, { probe, send: sender.send, now: T0 + 1 });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'no_quota');
  assert.equal(sender.calls.length, 1); // 平台只被调了一次
});

test('normalizeSendResult 的成败映射', () => {
  assert.equal(normalizeSendResult({ errcode: 0 }).ok, true);
  assert.equal(normalizeSendResult(true).ok, true);
  assert.equal(normalizeSendResult({ ok: false, reason: 'x' }).reason, 'x');
  assert.equal(normalizeSendResult(null).reason, 'send_no_result');
  assert.equal(normalizeSendResult({ errcode: 43101 }).templateInvalid, false);
});

// ===== 批量排空 =====
test('flushQueue 汇总成败、通过率、模板标记与额度回写', () => {
  const probeTable = {
    T_OK: { errcode: 0 },
    T_DEAD: { errcode: 40037 },
  };
  const { probe } = fakeProbe(probeTable);
  const sender = fakeSender({ errcode: 0 });
  const templates = [{ id: 'T_OK', status: 'active' }, { id: 'T_DEAD', status: 'active' }];
  const queue = [
    { id: 'j1', template: 'T_OK', record: { granted: 1, sent: 0 }, payload: {} },
    { id: 'j2', template: 'T_DEAD', record: { granted: 1, sent: 0 }, payload: {} },
    { id: 'j3', template: 'T_OK', record: { granted: 1, sent: 1 }, payload: {} },
  ];
  const out = flushQueue(queue, { probe, send: sender.send, now: T0, templates });
  assert.equal(out.processed, 3);
  assert.equal(out.sent, 1);
  assert.equal(out.failed, 2);
  // 三个任务发送前都先探测，j3 探测通过后才死在额度关，所以校验记录共 3 条
  assert.equal(out.checks.length, 3);
  assert.equal(out.stats.total, 3);
  assert.equal(out.stats.passed, 2);
  assert.equal(out.stats.failed, 1);
  assert.equal(out.stats.passRate, 2 / 3);
  const dead = out.templates.find((t) => t.id === 'T_DEAD');
  assert.equal(dead.status, 'invalid');
  assert.deepEqual(out.marked.map((t) => t.id), ['T_DEAD']);
  assert.equal(out.recordUpdates.length, 1);
  assert.equal(out.recordUpdates[0].jobId, 'j1');
  assert.equal(out.recordUpdates[0].record.sent, 1);
  assert.equal(sender.calls.length, 1);
  assert.equal(queue.length, 3); // 队列本身不被函数改动
});

// ===== 定时巡检 =====
test('scanTemplates 每天扫所有在用模板，失效的标出并出通过率', () => {
  const { probe, calls } = fakeProbe({
    T_A: { errcode: 0 },
    T_B: { errcode: 40037 },
    T_C: { errcode: 0 },
  });
  const templates = [
    { id: 'T_A', status: 'active' },
    { id: 'T_B', status: 'active' },
    { id: 'T_C', status: 'invalid' }, // 已标出的不在“在用”范围，不重复扫
  ];
  const report = scanTemplates(templates, probe, T0);
  assert.deepEqual(calls.sort(), ['T_A', 'T_B']);
  assert.equal(report.scanned, 2);
  assert.equal(report.stats.total, 2);
  assert.equal(report.stats.passed, 1);
  assert.equal(report.stats.failed, 1);
  assert.equal(report.stats.passRate, 0.5);
  assert.equal(report.ok, false);
  const b = report.templates.find((t) => t.id === 'T_B');
  assert.equal(b.status, 'invalid');
  assert.equal(b.markedAt, T0);
  assert.deepEqual(report.marked.map((t) => t.id).sort(), ['T_B', 'T_C']);
});

test('scanTemplates 全部有效时报告 ok 且通过率 1', () => {
  const report = scanTemplates([{ id: 'A' }, { id: 'B' }], () => ({ valid: true }), T0);
  assert.equal(report.scanned, 2);
  assert.equal(report.stats.passRate, 1);
  assert.equal(report.ok, true);
  assert.equal(report.marked.length, 0);
});

test('scanTemplates 空模板表不报错', () => {
  const report = scanTemplates([], () => { throw new Error('should not call'); }, T0);
  assert.equal(report.scanned, 0);
  assert.deepEqual(report.stats, { total: 0, passed: 0, failed: 0, passRate: 0 });
  assert.equal(report.ok, true);
});

test('createDailyScanTask 是可运行的每日任务，缺探测函数直接报错', () => {
  assert.throws(() => createDailyScanTask({ templates: [] }), /probe/);
  const { probe } = fakeProbe({ T: { valid: true } });
  const task = createDailyScanTask({ templates: [{ id: 'T' }], probe, now: T0 });
  assert.equal(task.name, 'subscribe-template-daily-scan');
  assert.equal(task.cron, '17 3 * * *');
  assert.equal(task.intervalMs, DAILY_SCAN_INTERVAL_MS);
  assert.equal(task.lastRunAt, null);
  const report = task.run();
  assert.equal(task.lastRunAt, T0);
  assert.equal(task.lastReport.scanned, 1);
  assert.equal(report.stats.passRate, 1);
});

// ===== 周期由变更频率定出 =====
test('scanInterval 默认每天，档位随频率加密', () => {
  assert.equal(scanInterval(), DAY_MS);
  assert.equal(scanInterval('normal'), DAY_MS);
  assert.equal(scanInterval('daily'), DAY_MS);
  assert.equal(scanInterval('low'), 7 * DAY_MS);
  assert.equal(scanInterval('medium'), 6 * HOUR_MS);
  assert.equal(scanInterval('high'), HOUR_MS);
  assert.equal(scanInterval('WEIRD'), DAY_MS);
});

test('scanInterval 数字按日均变更次数缩短周期并夹边界', () => {
  assert.equal(scanInterval(1), DAY_MS); // 每天变 1 次 -> 每天扫
  assert.equal(scanInterval(2), DAY_MS / 2); // 12 小时
  assert.equal(scanInterval(4), DAY_MS / 4); // 6 小时
  assert.equal(scanInterval(0), DAY_MS);
  assert.equal(scanInterval(100), HOUR_MS); // 夹到最小 1 小时
  assert.equal(scanInterval(2, { minMs: 60_000 }), 12 * HOUR_MS);
});

test('nextScanAt 与 shouldScan 调度门', () => {
  assert.equal(nextScanAt(null, 'high'), null);
  assert.equal(nextScanAt(T0, 'normal'), T0 + DAY_MS);
  assert.equal(shouldScan(null, T0).due, true);
  assert.equal(shouldScan(T0, T0 + HOUR_MS, DAY_MS).due, false);
  assert.equal(shouldScan(T0, T0 + DAY_MS).due, true);
  const gate = shouldScan(T0, T0 + 2 * HOUR_MS, 6 * HOUR_MS);
  assert.equal(gate.due, false);
  assert.equal(gate.elapsed, 2 * HOUR_MS);
});

// ===== 完整事故链路（需求原文的端到端复述）=====
test('事故链路：额度归零不排队、巡检发现下架并标记、通过率可统计、换新模板恢复', () => {
  // 平台侧：旧发货模板半年前已下架；新模板有效
  const platformState = {
    TPL_SHIP_OLD: { errcode: 40037, errmsg: 'template has been removed' },
    TPL_SHIP_NEW: { errcode: 0 },
  };
  const { probe } = fakeProbe(platformState);
  const sender = fakeSender((req) =>
    req.templateId === 'TPL_SHIP_OLD' ? { errcode: 40037 } : { errcode: 0, msgid: 'm1' });
  const now = T0;

  // 两个用户的订阅记录：u1 还有 1 条一次性额度；u2 的额度早已用完（旧逻辑当成永久有效）
  const u1Record = { granted: 1, sent: 0 };
  const u2Record = { granted: 1, sent: 1 };

  // 修复一（额度）：u2 额度扣到零，排队闸门直接拒绝，队列里不会出现它
  const q2 = enqueue([], { id: 'ship-u2', template: 'TPL_SHIP_OLD', to: 'u2', record: u2Record }, { now });
  assert.equal(q2.ok, false);
  assert.equal(q2.reason, 'no_quota');

  // 修复二+四（定时巡检）：每天扫一遍所有在用模板，旧模板探测失败被标出，通过率统计出来
  let templates = [{ id: 'TPL_SHIP_OLD', status: 'active' }];
  const scan = scanTemplates(templates, probe, now);
  assert.equal(scan.scanned, 1);
  assert.equal(scan.stats.total, 1);
  assert.equal(scan.stats.passed, 0);
  assert.equal(scan.stats.failed, 1);
  assert.equal(scan.marked[0].id, 'TPL_SHIP_OLD');
  templates = scan.templates;
  assert.equal(invalidTemplates(templates).length, 1); // 运营现在能在视图里看到

  // 标记生效后，旧模板的任务在排队闸就被拦下，不会走到平台
  const q1Old = enqueue([], { id: 'ship-u1-old', template: 'TPL_SHIP_OLD', to: 'u1', record: u1Record }, { now, templates });
  assert.equal(q1Old.ok, false);
  assert.equal(q1Old.reason, 'template_invalid');

  // 即便绕过排队直接发送，发送前探测也会挡住，且平台发送次数为 0
  const direct = dispatch(
    { id: 'ship-u1-old', template: 'TPL_SHIP_OLD', to: 'u1', record: u1Record },
    { probe, send: sender.send, now },
  );
  assert.equal(direct.ok, false);
  assert.equal(direct.reason, 'template_invalid');
  assert.equal(sender.calls.length, 0);

  // 运营换新模板并登记为在用
  templates = applyCheck(templates, { templateId: 'TPL_SHIP_NEW', valid: true }, now);
  const queued = enqueue([], { id: 'ship-u1-new', template: 'TPL_SHIP_NEW', to: 'u1', record: u1Record }, { now, templates });
  assert.equal(queued.ok, true);

  // 修复三（发送链路 + 扣减）：探测通过 -> 平台受理 -> 额度扣到零
  const out = flushQueue(queued.queue, { probe, send: sender.send, now, templates });
  assert.equal(out.sent, 1);
  assert.equal(sender.calls.length, 1);
  assert.equal(sender.calls[0].templateId, 'TPL_SHIP_NEW');
  assert.equal(out.recordUpdates[0].record.sent, 1);
  assert.equal(out.recordUpdates[0].record.left, 0);

  // 扣到零之后，u1 再来一条同样排不进去——不会再发空请求
  const q1Again = enqueue(
    [],
    { id: 'ship-u1-again', template: 'TPL_SHIP_NEW', to: 'u1', record: out.recordUpdates[0].record },
    { now, templates },
  );
  assert.equal(q1Again.reason, 'no_quota');

  // 全程没有任何一次针对已下架旧模板的平台发送
  assert.ok(sender.calls.every((c) => c.templateId !== 'TPL_SHIP_OLD'));

  // 周期由变更频率定出：高频模板的巡检周期明显短于每日基线
  assert.ok(scanInterval('high') < scanInterval('normal'));
  assert.equal(scanInterval('normal'), DAILY_SCAN_INTERVAL_MS);
});
