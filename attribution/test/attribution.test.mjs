
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DIRECT_CHANNEL,
  parseQueryString,
  encodeCompactScene,
  decodeCompactScene,
  isCompactToken,
  parseScene,
  pickChannel,
  parseReferrerChannel,
  createAttributionStore,
  recordAttributionOnce,
  ingestVisit,
  listRecords,
  queryChannelReport,
  reportPage,
  reportCsv,
  csvEscape,
  createReportService,
} from '../src/attribution.mjs';
import { buildVisitEvent } from '../../scanentry/src/scanentry.mjs';

// ---------- query 键值格式（格式一） ----------

test('query 解析基础键值', () => {
  assert.deepEqual(parseQueryString('channel=qr_booth&campaign=spring'), {
    channel: 'qr_booth',
    campaign: 'spring',
  });
});

test('query 值做 URI 解码，+ 按空格处理', () => {
  assert.equal(parseQueryString('n=x%20y&m=a+b').n, 'x y');
  assert.equal(parseQueryString('m=a+b').m, 'a b');
});

test('畸形百分号转义不抛错，回退原文', () => {
  assert.equal(parseQueryString('k=%E4').k, '%E4');
});

test('空 query 得到空对象', () => {
  assert.deepEqual(parseQueryString(''), {});
  assert.deepEqual(parseQueryString(null), {});
});

// ---------- 紧凑编码 K1（格式二，全系统唯一解码处） ----------

test('紧凑码编解码往返：渠道与活动参数', () => {
  const code = encodeCompactScene({ channel: 'qr_booth', campaign: '2026spring' });
  assert.ok(code.startsWith('K1.'));
  const params = decodeCompactScene(code);
  assert.equal(params.channel, 'qr_booth');
  assert.equal(params.campaign, '2026spring');
  assert.equal(pickChannel(params), 'qr_booth');
});

test('紧凑码支持中文值（UTF-8 base64）', () => {
  const code = encodeCompactScene({ channel: '扫码海报', city: '上海' });
  const params = decodeCompactScene(code);
  assert.equal(params.channel, '扫码海报');
  assert.equal(params.city, '上海');
});

test('紧凑解码宽容历史变体：标准 base64 带填充、url-safe 无填充、无前缀', () => {
  const body = new URLSearchParams({ channel: 'qr_stand', p: 'x' }).toString();
  const standardPadded = 'K1.' + Buffer.from(body, 'utf8').toString('base64'); // 含 +/ 与 = 填充
  const urlSafeNoPad = Buffer.from(body, 'utf8').toString('base64url'); // 无前缀
  assert.equal(decodeCompactScene(standardPadded).channel, 'qr_stand');
  assert.equal(decodeCompactScene(urlSafeNoPad).channel, 'qr_stand');
  assert.equal(isCompactToken(standardPadded), true);
  assert.equal(isCompactToken(urlSafeNoPad), true);
  assert.equal(isCompactToken('pages/index'), false);
  assert.equal(isCompactToken(''), false);
});

test('parseScene 识别三种形态：query URL / 裸 query / 紧凑码 / 载体内嵌紧凑码', () => {
  const byQueryUrl = parseScene('pages/landing?channel=qr_poster&id=7');
  assert.equal(byQueryUrl.format, 'query');
  assert.equal(byQueryUrl.channel, 'qr_poster');

  const byBareQuery = parseScene('ch=scan01&t= Booth'.replace(' ', '%20'));
  assert.equal(byBareQuery.format, 'query');
  assert.equal(byBareQuery.channel, 'scan01');

  const compact = encodeCompactScene({ c: 'qr_compact' });
  const byCompact = parseScene(compact);
  assert.equal(byCompact.format, 'compact');
  assert.equal(byCompact.channel, 'qr_compact'); // c 是渠道别名

  const carried = parseScene(`https://m.example.com/scan?scene=${compact}`);
  assert.equal(carried.format, 'carried-compact');
  assert.equal(carried.channel, 'qr_compact');

  const plain = parseScene('pages/home');
  assert.equal(plain.format, 'unknown');
  assert.equal(plain.channel, null);

  assert.equal(parseScene('').format, 'empty');
});

test('渠道键别名 channel/ch/c/渠道 都能取到', () => {
  assert.equal(pickChannel({ ch: 'a' }), 'a');
  assert.equal(pickChannel({ c: 'b' }), 'b');
  assert.equal(pickChannel({ 渠道: 'c' }), 'c');
  assert.equal(pickChannel({ channel: 'd', ch: 'e' }), 'd'); // 规范键优先
  assert.equal(pickChannel({ channel: '  ' }), null);
});

// ---------- 事故回归：客户端/服务端两份解码规则不一致 ----------

test('事故复现：旧服务端副本漏剥 K1 前缀导致识别成空，收拢后的唯一解码器正常', () => {
  const code = encodeCompactScene({ channel: 'qrcode_booth', campaign: 'spring' });

  // 测试内复刻事故时“服务端那份”的漂移规则：不剥前缀，直接整体 base64 解码，
  // 解出的内容不是合法 query，渠道为空 —— 对应“同一个码在客户端能识别，在服务端识别成空”。
  function legacyServerDecode(token) {
    try {
      return parseQueryString(Buffer.from(String(token), 'base64').toString('utf8'));
    } catch {
      return {};
    }
  }
  const buggy = legacyServerDecode(code);
  assert.notEqual(buggy.channel, 'qrcode_booth');

  // 修复后解码规则只此一份，任何入口拿到同一原始串都得到同一渠道。
  assert.equal(decodeCompactScene(code).channel, 'qrcode_booth');
  assert.equal(parseScene(code).channel, 'qrcode_booth');

  // 客户端透传上来的带 scene 载体的 URL 也由这一份解码器处理。
  const clientUpload = buildVisitEvent({
    sessionId: 's-div',
    scanResult: `https://m.example.com/q?scene=${code}`,
  });
  assert.equal(parseScene(clientUpload.sceneRaw).channel, 'qrcode_booth');
});

// ---------- 来源地址解析 ----------

test('空来源（扫码落地页）归 direct', () => {
  assert.equal(parseReferrerChannel(''), DIRECT_CHANNEL);
  assert.equal(parseReferrerChannel(null), DIRECT_CHANNEL);
});

test('来源 URL 命中已知域名规则', () => {
  assert.equal(parseReferrerChannel('https://wx.qq.com/'), 'wechat');
  assert.equal(parseReferrerChannel('https://m.weibo.cn/u/1'), 'weibo');
  assert.equal(parseReferrerChannel('https://www.zhihu.com/question/1'), 'zhihu');
});

test('来源 URL 上的显式渠道参数优先于域名规则', () => {
  assert.equal(parseReferrerChannel('https://weibo.com/?utm_source=qrcode_ad'), 'qrcode_ad');
  assert.equal(parseReferrerChannel('https://example.com/landing?channel=partner_x'), 'partner_x');
});

test('有来源但识别不出归 referral，而不是 direct', () => {
  assert.equal(parseReferrerChannel('https://some-unknown-site.example/p'), 'referral');
});

// ---------- 幂等写入：同一会话只写一次 ----------

test('首次写入返回 inserted，同 sessionId 第二次被拦截并返回已有记录', () => {
  const store = createAttributionStore();
  const first = recordAttributionOnce(store, { sessionId: 's1', channel: 'qr', ts: 1 });
  assert.equal(first.inserted, true);
  const second = recordAttributionOnce(store, { sessionId: 's1', channel: 'direct', ts: 2 });
  assert.equal(second.inserted, false);
  assert.equal(second.duplicated, true);
  assert.equal(second.record.channel, 'qr'); // 先写的场景渠道不被后补的 direct 覆盖
  assert.equal(store.bySession.size, 1);
  assert.equal(store.inserted, 1);
  assert.equal(store.duplicated, 1);
});

test('缺少 sessionId 直接报错（幂等判据必须是会话标识）', () => {
  const store = createAttributionStore();
  assert.throws(() => recordAttributionOnce(store, { channel: 'qr' }), /sessionId is required/);
});

test('ingestVisit：场景渠道优先于空来源的 direct 补写', () => {
  const store = createAttributionStore();
  const r = ingestVisit(store, {
    sessionId: 's-scan',
    sceneRaw: 'channel=qr_booth&campaign=spring',
    referrer: '',
    ts: 1000,
  });
  assert.equal(r.inserted, true);
  assert.equal(r.record.channel, 'qr_booth');
  assert.equal(r.record.source, 'scene');
  assert.equal(r.record.sceneFormat, 'query');

  // 模拟旧逻辑的“随后按来源地址补一条”：同一 session 再喂一次来源归因，必须被幂等挡住。
  const again = ingestVisit(store, {
    sessionId: 's-scan',
    sceneRaw: '',
    referrer: '',
    ts: 2000,
  });
  assert.equal(again.inserted, false);
  assert.equal(again.record.channel, 'qr_booth');
  assert.equal(listRecords(store).length, 1);
});

test('ingestVisit：紧凑码扫码同样落到真实渠道', () => {
  const store = createAttributionStore();
  const code = encodeCompactScene({ channel: 'qrcode_poster' });
  const r = ingestVisit(store, { sessionId: 's-c', sceneRaw: code, referrer: '' });
  assert.equal(r.record.channel, 'qrcode_poster');
  assert.equal(r.record.sceneFormat, 'compact');
  assert.equal(r.record.source, 'scene');
});

test('ingestVisit：无场景但有来源地址时按来源归因', () => {
  const store = createAttributionStore();
  const r = ingestVisit(store, {
    sessionId: 's-ref',
    sceneRaw: '',
    referrer: 'https://m.weibo.cn/feed',
  });
  assert.equal(r.record.channel, 'weibo');
  assert.equal(r.record.source, 'referrer');
});

test('ingestVisit：无场景无来源才是真 direct', () => {
  const store = createAttributionStore();
  const r = ingestVisit(store, { sessionId: 's-direct', sceneRaw: '', referrer: '' });
  assert.equal(r.record.channel, DIRECT_CHANNEL);
  assert.equal(r.record.source, 'direct');
});

// ---------- 事故数字回归：43% -> 9% ----------

test('事故夹具：旧的“两条并存+取最新”报表得到 direct 43%，幂等单条查询得到 9%', () => {
  // 100 个会话：
  //   34 个扫码会话：先写场景渠道 qrcode_booth，后被“按空来源补写”的 direct 记录（时间更晚）
  //   9 个真·直接访问：只有一条 direct
  //   57 个其他来源：wechat 20 / weibo 18 / baidu 19
  const T0 = 1_796_000_000_000;
  const rows = [];
  for (let i = 0; i < 34; i += 1) {
    const sid = `scan-${i}`;
    rows.push({ sessionId: sid, channel: 'qrcode_booth', source: 'scene', ts: T0 + i });
    rows.push({ sessionId: sid, channel: DIRECT_CHANNEL, source: 'referrer-backfill', ts: T0 + 10_000 + i });
  }
  for (let i = 0; i < 9; i += 1) {
    rows.push({ sessionId: `direct-${i}`, channel: DIRECT_CHANNEL, source: 'direct', ts: T0 + 20_000 + i });
  }
  const refChannels = [['wechat', 20], ['weibo', 18], ['baidu', 19]];
  let n = 0;
  for (const [channel, count] of refChannels) {
    for (let i = 0; i < count; i += 1) {
      rows.push({ sessionId: `ref-${n}`, channel, source: 'referrer', ts: T0 + 30_000 + n });
      n += 1;
    }
  }
  assert.equal(rows.length, 34 * 2 + 9 + 57);

  // 旧报表口径：每个会话按时间取最新一条。
  const latestBySession = new Map();
  for (const row of rows) {
    const prev = latestBySession.get(row.sessionId);
    if (!prev || row.ts > prev.ts) latestBySession.set(row.sessionId, row);
  }
  const legacyRows = [...latestBySession.values()];
  const legacyDirect = legacyRows.filter((r) => r.channel === DIRECT_CHANNEL).length;
  assert.equal(legacyRows.length, 100);
  assert.equal(legacyDirect, 43); // 34 个被补写覆盖的扫码 + 9 个真 direct
  assert.equal(legacyDirect / legacyRows.length, 0.43);

  // 修复后：归因表每会话只有一条（走幂等写入重建），报表用同一份查询。
  const service = createReportService();
  for (let i = 0; i < 34; i += 1) {
    // 每个扫码会话的事件只上报一次；即使服务端内部两条归因路径都尝试，幂等也只留一条。
    service.ingest(buildVisitEvent({
      sessionId: `scan-${i}`,
      scanResult: i % 2 === 0
        ? 'pages/landing?channel=qrcode_booth&campaign=dec'
        : encodeCompactScene({ channel: 'qrcode_booth', campaign: 'dec' }),
      referrer: '',
      ts: T0 + i,
    }));
    // 模拟“随后按来源地址补一条”的第二次写入尝试
    service.ingest({ sessionId: `scan-${i}`, sceneRaw: '', referrer: '', ts: T0 + 10_000 + i });
  }
  for (let i = 0; i < 9; i += 1) {
    service.ingest({ sessionId: `direct-${i}`, sceneRaw: '', referrer: '', ts: T0 + 20_000 + i });
  }
  const refEvents = [];
  const refHosts = { wechat: 'https://wx.qq.com/', weibo: 'https://m.weibo.cn/', baidu: 'https://www.baidu.com/' };
  for (const [channel, count] of refChannels) {
    for (let i = 0; i < count; i += 1) {
      refEvents.push({ sessionId: `ref-${refEvents.length}`, sceneRaw: '', referrer: refHosts[channel], ts: T0 + 30_000 + refEvents.length });
    }
  }
  refEvents.forEach((e) => service.ingest(e));

  const records = listRecords(service.store);
  assert.equal(records.length, 100); // 每会话恰好一条
  assert.equal(service.store.duplicated, 34); // 34 次补写被幂等拦截

  const report = service.report();
  assert.equal(report.total, 100);
  assert.equal(report.directCount, 9);
  assert.equal(report.directShare, 0.09); // 43% -> 9%
  const qr = report.channels.find((c) => c.channel === 'qrcode_booth');
  assert.equal(qr.count, 34); // 被掩盖的扫码批次回到正确渠道
});

// ---------- 报表查询 / 页面 / 导出同口径 ----------

test('queryChannelReport 按时间窗左闭右开过滤并分组排序', () => {
  const records = [
    { sessionId: 'a', channel: 'qr', ts: 100 },
    { sessionId: 'b', channel: 'qr', ts: 200 },
    { sessionId: 'c', channel: DIRECT_CHANNEL, ts: 300 },
    { sessionId: 'd', channel: 'weibo', ts: 400 },
  ];
  const report = queryChannelReport(records, { from: 100, to: 300 });
  assert.equal(report.total, 2); // ts=100 含，ts=300 不含
  assert.deepEqual(report.channels.map((c) => c.channel), ['qr']);

  const all = queryChannelReport(records);
  assert.equal(all.total, 4);
  assert.deepEqual(all.channels.map((c) => c.channel), ['qr', DIRECT_CHANNEL, 'weibo']); // 计数降序，同分按名
  assert.equal(all.channels[0].share, 0.5);
});

test('页面视图模型与 CSV 导出来自同一份查询，数字一致', () => {
  const records = [
    { sessionId: 'a', channel: 'qrcode_booth', ts: 1 },
    { sessionId: 'b', channel: 'qrcode_booth', ts: 2 },
    { sessionId: 'c', channel: DIRECT_CHANNEL, ts: 3 },
  ];
  const page = reportPage(records);
  assert.equal(page.total, 3);
  assert.equal(page.directSharePercent, 33.33);
  assert.deepEqual(page.rows, [
    { channel: 'qrcode_booth', visitors: 2, sharePercent: 66.67 },
    { channel: DIRECT_CHANNEL, visitors: 1, sharePercent: 33.33 },
  ]);

  const csv = reportCsv(records);
  assert.ok(csv.startsWith('\uFEFF')); // UTF-8 BOM，Excel 识别中文
  const body = csv.replace(/^\uFEFF/, '');
  const lines = body.split('\r\n');
  assert.equal(lines[0], '渠道,访问数,占比');
  assert.equal(lines[1], 'qrcode_booth,2,66.67%');
  assert.equal(lines[2], 'direct,1,33.33%');
  assert.equal(lines[3], '合计,3,100%');

  // 同一个 service 的 page 与 csv 口径必须一致
  const service = createReportService(createAttributionStore());
  records.forEach((r) => service.store.bySession.set(r.sessionId, r));
  const svcPage = service.page();
  const svcCsv = service.csv();
  for (const row of svcPage.rows) {
    assert.ok(svcCsv.includes(`${row.channel},${row.visitors},${row.sharePercent}%`));
  }
});

test('CSV 对含逗号/引号的渠道名做转义', () => {
  const csv = reportCsv([{ sessionId: 'a', channel: 'a,b"c', ts: 1 }]);
  const line = csv.split('\r\n')[1];
  assert.equal(line, '"a,b""c",1,100%');
  assert.equal(csvEscape('x,y'), '"x,y"');
});

test('空表报表不报错，占比为 0', () => {
  const report = queryChannelReport([]);
  assert.equal(report.total, 0);
  assert.deepEqual(report.channels, []);
  assert.equal(report.directShare, 0);
  assert.ok(reportCsv([]).includes('合计,0,100%'));
  assert.deepEqual(reportPage([]).rows, []);
});
