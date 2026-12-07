#!/usr/bin/env node
// 发货通知事故复现与修复链路演示：
// 跑法：node subscribe/scripts/incident-demo.mjs（仓库根目录或 subscribe/ 下均可）
// 全程用内存假平台，不依赖网络与外部服务；关键不变量用 assert 守住，失败即非零退出。
import assert from 'node:assert/strict';
import {
  DAY_MS,
  HOUR_MS,
  quotaLeft,
  enqueue,
  dispatch,
  flushQueue,
  scanTemplates,
  scanInterval,
  shouldScan,
  createDailyScanTask,
  invalidTemplates,
  applyCheck,
  validationStats,
} from '../src/subscribe.mjs';

const T0 = Date.UTC(2026, 11, 8, 3, 17, 0); // 巡检时刻：2026-12-08 03:17

function section(title) {
  console.log(`\n===== ${title} =====`);
}
function show(label, value) {
  console.log(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

// 假平台：模板表模拟微信订阅消息平台。旧发货模板半年前（约 2026-06）被下架，
// 平台对它的探测和发送都返回 40037（template_id 失效）。
const platformTemplates = new Map([
  ['TPL_SHIP_NOTIFY', { alive: false, errcode: 40037, errmsg: 'template_id has been removed' }],
  ['TPL_SHIP_NOTIFY_V2', { alive: true, errcode: 0, errmsg: 'ok' }],
  ['TPL_REFUND_NOTIFY', { alive: true, errcode: 0, errmsg: 'ok' }],
]);
const platformCalls = { probe: [], send: [] };

const platformProbe = (templateId) => {
  platformCalls.probe.push(templateId);
  const tpl = platformTemplates.get(templateId);
  if (!tpl) return { errcode: 40037, errmsg: 'invalid template_id' };
  // 探测接口返回模板当前状态；alive=false 即已下架
  return tpl.alive ? { errcode: 0 } : { errcode: tpl.errcode, errmsg: tpl.errmsg };
};

const platformSend = (request) => {
  platformCalls.send.push(request);
  const tpl = platformTemplates.get(request.templateId);
  if (!tpl || !tpl.alive) return { errcode: 40037, errmsg: 'invalid template_id' };
  if (!request.data || !request.data.orderNo) return { errcode: 47003, errmsg: 'argument invalid' };
  return { errcode: 0, errmsg: 'ok', msgid: `msg_${platformCalls.send.length}` };
};

// 运营自己库里的模板登记表（对应数据库模板表）
let templateRegistry = [
  { id: 'TPL_SHIP_NOTIFY', status: 'active', name: '发货通知（旧）' },
  { id: 'TPL_REFUND_NOTIFY', status: 'active', name: '退款通知' },
];

// 订阅记录表：下单时前端弹授权框，授权结果回写这里。
// granted 是这次授权拿到的一次性条数，sent 是已用条数。
const subscriptionRows = [
  { openid: 'user-1001', template: 'TPL_SHIP_NOTIFY', granted: 1, sent: 0 }, // 还有 1 条额度
  { openid: 'user-1002', template: 'TPL_SHIP_NOTIFY', granted: 1, sent: 1 }, // 额度早用完，旧逻辑仍当永久有效
  { openid: 'user-1003', template: 'TPL_SHIP_NOTIFY', granted: 1, sent: 0 },
];

section('0. 事故现场：旧发送逻辑裸调平台');
// 旧逻辑：不管模板是否失效、不管本地额度，拿到模板编号就调平台。
// 两周里 200 多条投诉对应的排队消息，就这样一条条打成无效请求。
const legacyQueue = subscriptionRows.map((row, i) => ({
  id: `ship-event-${i + 1}`,
  template: row.template,
  to: row.openid,
  payload: { orderNo: `ORDER-${1000 + i}` },
  record: row,
}));
const legacyResults = legacyQueue.map((job) => platformSend({ templateId: job.template, touser: job.to, data: job.payload }));
const legacyFailed = legacyResults.filter((r) => r.errcode !== 0).length;
show('旧链路发出的平台请求数', platformCalls.send.length);
show('其中被平台拒绝（40037 模板已下架）', legacyFailed);
assert.equal(legacyFailed, legacyQueue.length, '旧链路对死模板的请求全部失败');
const legacyDeadSends = platformCalls.send.filter((r) => r.templateId === 'TPL_SHIP_NOTIFY').length;
show('其中打向已下架旧模板的请求数', legacyDeadSends);
console.log('-> 模板半年前下架，但代码从未校验模板有效性；授权额度也没有扣减概念。');

section('1. 定时巡检：每天扫一遍所有在用模板，周期由变更频率定出');
const dailyTask = createDailyScanTask({ templates: templateRegistry, probe: platformProbe, now: T0 });
const scanReport = dailyTask.run();
show('巡检任务', { name: dailyTask.name, cron: dailyTask.cron, intervalMs: dailyTask.intervalMs });
show('扫描模板数', scanReport.scanned);
show('校验统计', scanReport.stats);
show('被标出的模板', scanReport.marked.map((t) => ({ id: t.id, status: t.status, reason: t.reason, markedAt: t.markedAt })));
templateRegistry = scanReport.templates;
assert.equal(scanReport.stats.passRate, 1 / 2, '两个在用模板一个失效，通过率应为 0.5');
assert.deepEqual(scanReport.marked.map((t) => t.id), ['TPL_SHIP_NOTIFY']);
assert.equal(invalidTemplates(templateRegistry).length, 1, '运营视图能看到 1 个失效模板');

// 周期策略：模板变更越频繁，探测周期越短；全量基线仍是每天
const cadence = [
  ['low（几乎不变）', scanInterval('low')],
  ['normal（常规）', scanInterval('normal')],
  ['medium（经常变）', scanInterval('medium')],
  ['high（频繁变）', scanInterval('high')],
  ['数字 4 次/天', scanInterval(4)],
];
for (const [label, ms] of cadence) show(`扫描周期 ${label}`, `${ms / HOUR_MS} 小时`);
assert.ok(scanInterval('high') < scanInterval('normal'));
assert.equal(shouldScan(T0 - DAY_MS - 1, T0, DAY_MS).due, true, '距上次扫描超过一天应触发');
assert.equal(shouldScan(T0 - HOUR_MS, T0, DAY_MS).due, false, '不到一天不应重复全量扫描');
console.log('-> 平台不主动通知下架；每天 03:17 的巡检把失效模板主动标出来，校验通过率可统计。');

section('2. 排队闸门：额度每次发送后扣减，扣到零不能再排');
for (const row of subscriptionRows) {
  const job = {
    id: `ship-${row.openid}`,
    template: row.template,
    to: row.openid,
    payload: { orderNo: `ORDER-${row.openid}` },
    record: row,
  };
  // 先只验额度闸门（不传模板表）：u1002 额度为 0，必须在入队前被拒
  const byQuota = enqueue([], job, { now: T0 });
  if (row.sent >= row.granted) {
    assert.equal(byQuota.ok, false);
    assert.equal(byQuota.reason, 'no_quota');
    show(`用户 ${row.openid}（剩余额度 ${quotaLeft(row)}）排队结果`, byQuota.reason);
  } else {
    assert.equal(byQuota.ok, true, '有额度的记录在额度闸通过');
    // 正式排队链路会带上模板表：旧模板已被巡检标记，应被 template_invalid 拦下
    const gated = enqueue([], job, { now: T0, templates: templateRegistry });
    assert.equal(gated.ok, false);
    assert.equal(gated.reason, 'template_invalid');
    show(`用户 ${row.openid} 对已下架旧模板排队`, gated.reason);
  }
}
console.log('-> 一次性授权额度用完即止；零额度任务在排队入口就被拒绝，不再产生空请求。');

section('3. 换新模板后恢复：发送前探测 -> 闸门 -> 平台发送 -> 扣额度');
// 运营在平台申请新模板并登记入库
templateRegistry = applyCheck(templateRegistry, { templateId: 'TPL_SHIP_NOTIFY_V2', valid: true }, T0);
const freshRow = { openid: 'user-1001', template: 'TPL_SHIP_NOTIFY_V2', granted: 1, sent: 0 };
const queued = enqueue(
  [],
  { id: 'ship-user-1001-new', template: 'TPL_SHIP_NOTIFY_V2', to: 'user-1001', payload: { orderNo: 'ORDER-1001' }, record: freshRow },
  { now: T0, templates: templateRegistry },
);
assert.equal(queued.ok, true);
show('入队结果', { ok: queued.ok, left: queued.left });

const beforeSendCalls = platformCalls.send.length;
const outcome = flushQueue(queued.queue, { probe: platformProbe, send: platformSend, now: T0, templates: templateRegistry });
show('排空结果', { processed: outcome.processed, sent: outcome.sent, failed: outcome.failed, stats: outcome.stats });
show('额度回写（供落库）', outcome.recordUpdates[0].record);
assert.equal(outcome.sent, 1);
assert.equal(outcome.stats.passRate, 1);
assert.equal(platformCalls.send.length - beforeSendCalls, 1, '新模板只调了一次平台发送');
assert.equal(outcome.recordUpdates[0].record.sent, 1);
assert.equal(outcome.recordUpdates[0].record.left, 0, '发送后额度扣到零');

// 同一用户再来一条：额度归零，排不进去
const again = enqueue(
  [],
  { id: 'ship-user-1001-again', template: 'TPL_SHIP_NOTIFY_V2', to: 'user-1001', payload: { orderNo: 'ORDER-1001-2' }, record: outcome.recordUpdates[0].record },
  { now: T0, templates: templateRegistry },
);
assert.equal(again.ok, false);
assert.equal(again.reason, 'no_quota');
show('额度归零后再次排队', again.reason);

section('4. 发送前探测兜底：探测与发送之间模板被下架也拦得住');
const lateProbe = dispatch(
  { id: 'late', template: 'TPL_SHIP_NOTIFY', to: 'user-1003', payload: { orderNo: 'ORDER-1003' }, record: { granted: 1, sent: 0 } },
  { probe: platformProbe, send: platformSend, now: T0 },
);
show('旧模板直接走 dispatch', { ok: lateProbe.ok, stage: lateProbe.stage, reason: lateProbe.reason });
assert.equal(lateProbe.ok, false);
assert.equal(lateProbe.reason, 'template_invalid');
const deadSendsAfterFix = platformCalls.send.filter((r) => r.templateId === 'TPL_SHIP_NOTIFY').length;
console.log(`新链路运行期间对旧死模板的平台发送次数：${deadSendsAfterFix - legacyDeadSends}（事故现场裸调阶段是 ${legacyDeadSends} 次）`);
assert.equal(deadSendsAfterFix, legacyDeadSends, '硬化链路绝不会向已失效模板发请求');

section('结论');
const overall = validationStats([
  ...scanReport.checks,
  ...outcome.checks,
  lateProbe.check,
]);
show('本次演示累计校验通过率', `${overall.passed}/${overall.total} = ${(overall.passRate * 100).toFixed(1)}%`);
console.log('全部不变量断言通过：模板失效可感知、标记对运营可见、通过率可统计、额度扣减且归零不排队、每日巡检与频率周期齐备。');
