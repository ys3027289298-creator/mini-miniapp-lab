
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_MS,
  startOfDay,
  dayKey,
  recomputeWindow,
  windowCovers,
  firstCoveringRun,
  planCost,
  analyzeGrowth,
  projectVolumes,
  planRecompute,
} from '../src/recompute.mjs';

// 固定一个北京时间中午的时刻：2026-12-08 12:00:00 +08:00 = 2026-12-08 04:00 UTC。
const NOW_BJ_NOON = Date.UTC(2026, 11, 8, 4, 0, 0);

test('dayKey / startOfDay 按北京时间划日界', () => {
  assert.equal(dayKey(NOW_BJ_NOON), '2026-12-08');
  // 北京 12-08 00:00 == UTC 12-07 16:00
  assert.equal(startOfDay(NOW_BJ_NOON), Date.UTC(2026, 11, 7, 16, 0, 0));
  // UTC 时刻 2026-12-07 17:00（北京 12-08 01:00）仍属北京 12-08
  assert.equal(dayKey(Date.UTC(2026, 11, 7, 17, 0)), '2026-12-08');
  // UTC 时刻 2026-12-07 15:00（北京 12-07 23:00）属北京 12-07
  assert.equal(dayKey(Date.UTC(2026, 11, 7, 15, 0)), '2026-12-07');
});

test('旧窗口：运行日 D 重算前天 D-2 整天（事故中的两天延迟来源）', () => {
  const w = recomputeWindow({ now: NOW_BJ_NOON, mode: 'day-before-yesterday' });
  assert.equal(w.partitionKey, '2026-12-06');
  assert.equal(w.lagDays, 2);
  // [北京 12-06 00:00, 北京 12-07 00:00)
  assert.equal(w.start, Date.UTC(2026, 11, 5, 16, 0, 0));
  assert.equal(w.end, Date.UTC(2026, 11, 6, 16, 0, 0));
  assert.equal(w.end - w.start, DAY_MS);
  assert.equal(windowCovers(w, Date.UTC(2026, 11, 5, 20, 0)), true); // 北京 12-06 04:00
  assert.equal(windowCovers(w, Date.UTC(2026, 11, 6, 16, 0)), false); // 北京 12-07 00:00 边界排除
});

test('新窗口：缩到当天 [今日 00:00, now)', () => {
  const w = recomputeWindow({ now: NOW_BJ_NOON, mode: 'same-day' });
  assert.equal(w.partitionKey, '2026-12-08');
  assert.equal(w.lagDays, 0);
  assert.equal(w.start, Date.UTC(2026, 11, 7, 16, 0, 0));
  assert.equal(w.end, NOW_BJ_NOON);
  assert.equal(windowCovers(w, Date.UTC(2026, 11, 7, 17, 0)), true); // 北京 12-08 01:00
  assert.equal(windowCovers(w, Date.UTC(2026, 11, 8, 4, 0)), false); // 右端 now 排除
});

test('completeDay 时当天窗口右端取次日 00:00', () => {
  const w = recomputeWindow({ now: NOW_BJ_NOON, mode: 'same-day', completeDay: true });
  assert.equal(w.end, Date.UTC(2026, 11, 8, 16, 0, 0)); // 北京 12-09 00:00
  assert.equal(w.end - w.start, DAY_MS);
});

test('事故时间线：D 日扫码在旧策略下 D+2 的任务才覆盖，新策略当天即可覆盖', () => {
  // 扫码发生在 D=2026-12-08 北京 09:00（UTC 01:00）
  const scanAt = Date.UTC(2026, 11, 8, 1, 0);

  // 旧策略：每天 02:00（北京）跑一次
  const legacyRuns = [
    Date.UTC(2026, 11, 7, 18, 0), // 北京 12-08 02:00（运行日 D）
    Date.UTC(2026, 11, 8, 18, 0), // 北京 12-09 02:00（D+1，明天看报表）
    Date.UTC(2026, 11, 9, 18, 0), // 北京 12-10 02:00（D+2，后天归正确渠道）
  ];
  const legacyFirst = firstCoveringRun({ eventTs: scanAt, runTimes: legacyRuns, mode: 'day-before-yesterday' });
  assert.ok(legacyFirst);
  assert.equal(legacyFirst.runAt, legacyRuns[2]); // 第三次运行（后天）才覆盖
  assert.equal(legacyFirst.window.partitionKey, '2026-12-08');

  // 新策略：当天 02:00 / 10:00 / 18:00 三次重算（8 小时新鲜度）
  const sameDayRuns = [
    Date.UTC(2026, 11, 7, 18, 0), // 北京 12-08 02:00：窗口只到 02:00，扫码还没发生
    Date.UTC(2026, 11, 8, 2, 0),   // 北京 12-08 10:00：覆盖 09:00 的扫码
    Date.UTC(2026, 11, 8, 10, 0), // 北京 12-08 18:00
  ];
  const freshFirst = firstCoveringRun({ eventTs: scanAt, runTimes: sameDayRuns, mode: 'same-day' });
  assert.ok(freshFirst);
  assert.equal(freshFirst.runAt, sameDayRuns[1]); // 当天 10 点那次就归到正确渠道
});

test('成本模型：每天 3 次相对每天 1 次，计算量正好 3 倍', () => {
  const volumes = [1000, 1200, 1100, 1500];
  const once = planCost({ dailyVolumes: volumes, runsPerDay: 1 });
  const thrice = planCost({ dailyVolumes: volumes, runsPerDay: 3 });
  assert.equal(once.totalCost, 4800);
  assert.equal(thrice.totalCost, 14400);
  assert.equal(thrice.totalCost / once.totalCost, 3);
  assert.equal(thrice.dailyCosts[0].cost, 3000);
  assert.equal(thrice.peakCost, 4500); // 1500 * 3
});

test('单行成本与窗口天数线性计入', () => {
  const c = planCost({ dailyVolumes: [100], runsPerDay: 1, windowDays: 2, unitCost: 2 });
  assert.equal(c.totalCost, 400); // 100 行/日 * 2 天窗口 * 1 次 * 2 成本
});

test('增长曲线分析：稳定 / 增长 / 下降与倍增天数', () => {
  const stable = analyzeGrowth([1000, 1010, 990, 1005]);
  assert.equal(stable.trend, 'stable');
  assert.ok(Math.abs(stable.avgDailyGrowth) < 0.005);

  const growing = analyzeGrowth([100, 110, 121, 133.1]); // 每天 +10%
  assert.equal(growing.trend, 'growing');
  assert.ok(Math.abs(growing.avgDailyGrowth - 0.1) < 1e-9);
  assert.ok(growing.doublingDays > 7 && growing.doublingDays < 8); // ln2/ln1.1 ≈ 7.27

  const declining = analyzeGrowth([100, 90, 81]);
  assert.equal(declining.trend, 'declining');
  assert.equal(analyzeGrowth([]).trend, 'unknown');
});

test('按增长曲线外推未来数据量', () => {
  const projected = projectVolumes([100, 110], 2); // 几何日均 10%
  assert.deepEqual(projected, [121, 133]); // 110*1.1=121 -> round；121*1.1=133.1 -> 133
});

test('planRecompute：8 小时新鲜度 -> 每天 3 次 -> 3 倍成本，预算内选当天窗口', () => {
  const decision = planRecompute({
    dailyVolumes: [1000, 1100, 1210, 1331],
    budget: 1_000_000,
    maxStalenessHours: 8,
  });
  assert.equal(decision.runsPerDay, 3);
  assert.equal(decision.costMultiplier, 3);
  assert.equal(decision.chosen, 'same-day');
  assert.equal(decision.withinBudget, true);
  assert.ok(decision.reason.includes('当天窗口'));
  assert.equal(decision.growth.trend, 'growing');
});

test('planRecompute：增长曲线外推会抬升绝对成本，预算不足时回退 T-2 窗口', () => {
  // 曲线快速增长并外推 30 天，当天 3 次成本远超小预算
  const decision = planRecompute({
    dailyVolumes: [1000, 1100, 1210],
    horizonDays: 30,
    budget: 50_000,
    maxStalenessHours: 8,
    unitCost: 1,
  });
  assert.equal(decision.chosen, 'day-before-yesterday');
  assert.equal(decision.withinBudget, false);
  assert.equal(decision.costMultiplier, 3);
  assert.ok(decision.projectedVolumes.length === 30);
  assert.ok(decision.sameDayCost > decision.legacyCost * 2);
  assert.ok(decision.reason.includes('超过预算'));
});

test('planRecompute：放宽新鲜度到 24 小时则每天 1 次，成本与旧方案持平', () => {
  const decision = planRecompute({
    dailyVolumes: [1000, 1000],
    budget: Infinity,
    maxStalenessHours: 24,
  });
  assert.equal(decision.runsPerDay, 1);
  assert.equal(decision.costMultiplier, 1);
  assert.equal(decision.chosen, 'same-day'); // 窗口仍是当天，只是频次不增加
});
