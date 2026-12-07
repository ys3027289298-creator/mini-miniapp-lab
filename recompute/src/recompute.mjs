
// recompute：归因表每日重算的窗口与成本规划
//
// 事故前：定时任务每天重算的是“前天”（运行日 D 的 T-2 分区）。
//   今天（D 日）扫码进来的用户，明天 D+1 的任务窗口是 D-1，覆盖不到 D；
//   要到后天 D+2 的任务窗口才是 D，报表才归到正确渠道 —— 新鲜度延迟两天。
// 修复：重算窗口缩到当天（same-day），当天内按固定频次多次重算，
//   数据当天即可进报表。代价是重算计算量按频次放大（事故口径为 3 倍：
//   8 小时新鲜度 -> 每天 3 次 vs 旧方案每天 1 次）。
// 绝对成本随数据量增长曲线上升，是否承担得起由 planRecompute 按曲线和预算定。

export const DAY_MS = 24 * 60 * 60 * 1000;

// 业务报表按北京时间（UTC+8）划日界；可用 tzOffsetMin 注入其他时区，测试可确定性构造。
export const DEFAULT_TZ_OFFSET_MIN = 8 * 60;

// 某时刻所在当地日的 00:00 对应的绝对时间戳。
export function startOfDay(ts, tzOffsetMin = DEFAULT_TZ_OFFSET_MIN) {
  const offsetMs = tzOffsetMin * 60_000;
  return Math.floor((Number(ts) + offsetMs) / DAY_MS) * DAY_MS - offsetMs;
}

// 某时刻的当地日期键 YYYY-MM-DD。
export function dayKey(ts, tzOffsetMin = DEFAULT_TZ_OFFSET_MIN) {
  const shiftedMidnightUtc = Math.floor((Number(ts) + tzOffsetMin * 60_000) / DAY_MS) * DAY_MS;
  const d = new Date(shiftedMidnightUtc);
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${d.getUTCFullYear()}-${month}-${day}`;
}

// 重算窗口。返回 { mode, partitionKey, start, end, lagDays }，区间左闭右开。
//   mode 'day-before-yesterday'（旧）：运行日 D 重算 D-2 整天 [D-2 00:00, D-1 00:00)，lagDays = 2
//   mode 'same-day'（新）：重算当天 [D 00:00, now)；completeDay 为真时右端取 D+1 00:00，lagDays = 0
export function recomputeWindow({
  now = Date.now(),
  mode = "same-day",
  tzOffsetMin = DEFAULT_TZ_OFFSET_MIN,
  completeDay = false,
} = {}) {
  const at = Number(now);
  const todayStart = startOfDay(at, tzOffsetMin);

  if (mode === "day-before-yesterday") {
    const start = todayStart - 2 * DAY_MS;
    const end = todayStart - 1 * DAY_MS;
    return {
      mode,
      partitionKey: dayKey(start, tzOffsetMin),
      start,
      end,
      lagDays: 2,
    };
  }

  const start = todayStart;
  const end = completeDay ? todayStart + DAY_MS : at;
  return {
    mode: "same-day",
    partitionKey: dayKey(at, tzOffsetMin),
    start,
    end,
    lagDays: 0,
  };
}

// 窗口是否覆盖某个事件时刻。
export function windowCovers(window, eventTs) {
  const ts = Number(eventTs);
  return ts >= window.start && ts < window.end;
}

// 给定一串定时运行时刻，找第一个窗口覆盖事件的运行（用于验证新鲜度延迟）。
export function firstCoveringRun({ eventTs, runTimes, mode = "same-day", tzOffsetMin = DEFAULT_TZ_OFFSET_MIN, completeDay = false }) {
  const runs = [...runTimes].map(Number).sort((a, b) => a - b);
  for (let i = 0; i < runs.length; i += 1) {
    const window = recomputeWindow({ now: runs[i], mode, tzOffsetMin, completeDay });
    if (windowCovers(window, eventTs)) {
      return { runIndex: i, runAt: runs[i], window };
    }
  }
  return null;
}

// ---------- 成本模型与增长曲线 ----------

// 重算成本：每个数据日的行数 × 窗口天数 × 每天重算次数 × 单行成本。
export function planCost({ dailyVolumes, runsPerDay = 1, windowDays = 1, unitCost = 1 }) {
  const volumes = (dailyVolumes ?? []).map(Number);
  const dailyCosts = volumes.map((rows, dayIndex) => ({
    dayIndex,
    rows: rows * windowDays,
    runsPerDay,
    cost: rows * windowDays * runsPerDay * unitCost,
  }));
  return {
    dailyCosts,
    totalCost: dailyCosts.reduce((sum, item) => sum + item.cost, 0),
    peakCost: dailyCosts.reduce((max, item) => Math.max(max, item.cost), 0),
    runsPerDay,
    windowDays,
    unitCost,
  };
}

// 增长曲线分析：几何日均增长率、倍增天数、趋势。
export function analyzeGrowth(dailyVolumes) {
  const volumes = (dailyVolumes ?? []).map(Number).filter((v) => Number.isFinite(v));
  if (volumes.length === 0) return { trend: "unknown", first: 0, last: 0, totalGrowth: 0, avgDailyGrowth: 0, doublingDays: null };
  const first = volumes[0];
  const last = volumes[volumes.length - 1];
  const totalGrowth = first > 0 ? last / first - 1 : 0;
  const avgDailyGrowth = volumes.length >= 2 && first > 0
    ? Math.pow(last / first, 1 / (volumes.length - 1)) - 1
    : 0;
  const doublingDays = avgDailyGrowth > 0 ? Math.log(2) / Math.log(1 + avgDailyGrowth) : null;
  const trend = avgDailyGrowth > 0.005 ? "growing" : avgDailyGrowth < -0.005 ? "declining" : "stable";
  return { trend, first, last, totalGrowth, avgDailyGrowth, doublingDays };
}

// 按当前几何增长率外推 horizonDays 天的日数据量。
export function projectVolumes(dailyVolumes, horizonDays) {
  const volumes = (dailyVolumes ?? []).map(Number);
  const { avgDailyGrowth } = analyzeGrowth(volumes);
  let current = volumes.length ? volumes[volumes.length - 1] : 0;
  const projected = [];
  for (let i = 0; i < horizonDays; i += 1) {
    current *= 1 + avgDailyGrowth;
    projected.push(Math.round(current));
  }
  return projected;
}

// 重算方案决策：
//   maxStalenessHours 是报表可接受的最大数据延迟，决定每天重算次数
//   （ceil(24 / 延迟)；8 小时 -> 3 次，即事故里的 3 倍计算量）。
// 把增长曲线（可外推）代入成本模型，与预算比较：预算内用当天窗口，否则回退 T-2 窗口。
export function planRecompute({
  dailyVolumes = [],
  budget = Infinity,
  maxStalenessHours = 8,
  unitCost = 1,
  horizonDays = 0,
} = {}) {
  const growth = analyzeGrowth(dailyVolumes);
  const projectedVolumes = horizonDays > 0 ? projectVolumes(dailyVolumes, horizonDays) : [];
  const curve = horizonDays > 0 ? [...dailyVolumes, ...projectedVolumes] : [...dailyVolumes];

  const runsPerDay = Math.max(1, Math.ceil(24 / maxStalenessHours));
  const legacy = planCost({ dailyVolumes: curve, runsPerDay: 1, windowDays: 1, unitCost });
  const sameDay = planCost({ dailyVolumes: curve, runsPerDay, windowDays: 1, unitCost });
  const costMultiplier = legacy.totalCost > 0 ? sameDay.totalCost / legacy.totalCost : runsPerDay;
  const withinBudget = sameDay.totalCost <= budget;

  const chosen = withinBudget ? "same-day" : "day-before-yesterday";
  const reason = withinBudget
    ? `增长曲线趋势为${growth.trend}（日均增长 ${(growth.avgDailyGrowth * 100).toFixed(2)}%），当天窗口按 ${maxStalenessHours} 小时新鲜度每天重算 ${runsPerDay} 次，成本为旧 T-2 方案的 ${costMultiplier} 倍（${sameDay.totalCost} <= 预算 ${budget}），采用当天窗口。`
    : `当天窗口方案成本 ${sameDay.totalCost} 超过预算 ${budget}（曲线趋势${growth.trend}），回退 T-2 窗口（成本 ${legacy.totalCost}）；需要扩容或放宽新鲜度要求后再切。`;

  return {
    chosen,
    maxStalenessHours,
    runsPerDay,
    costMultiplier,
    legacyCost: legacy.totalCost,
    sameDayCost: sameDay.totalCost,
    peakSameDayCost: sameDay.peakCost,
    budget,
    withinBudget,
    growth,
    projectedVolumes,
    reason,
  };
}
