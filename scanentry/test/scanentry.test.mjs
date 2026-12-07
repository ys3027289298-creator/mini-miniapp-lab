
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scene, trusted, fallback, extractRawScene, buildVisitEvent } from '../src/scanentry.mjs';

test('无参数时只返回路径', () => {
  assert.equal(scene('pages/a').path, 'pages/a');
});
test('解析参数', () => {
  assert.equal(scene('pages/a?id=1').params.id, '1');
});
test('参数被解码', () => {
  assert.equal(scene('pages/a?n=x%20y').params.n, 'x y');
});
test('必填都满足', () => {
  assert.equal(trusted({ id: '1' }, { required: ['id'] }).ok, true);
});
test('缺参数被指出', () => {
  assert.deepEqual(trusted({}, { required: ['id'] }).missing, ['id']);
});
test('参数齐全直达目标', () => {
  assert.equal(fallback({ ok: true }, 'index').at, 'target');
});
test('参数不全回首页', () => {
  assert.equal(fallback({ ok: false }, 'index').at, 'index');
});

// ---- 扫码上报边界：客户端只透传原始串，紧凑解码收拢到服务端 ----

test('带 query 的二维码 URL：无载体键时原样返回整段 query', () => {
  const raw = 'pages/landing?channel=qr_booth&campaign=spring';
  assert.equal(extractRawScene(raw), 'channel=qr_booth&campaign=spring');
});

test('query 键值格式里的百分号编码保持原样交给服务端', () => {
  const raw = 'https://m.example.com/p?channel=qr&name=%E6%89%AB%E7%A0%81';
  assert.equal(extractRawScene(raw), 'channel=qr&name=%E6%89%AB%E7%A0%81');
});

test('scene 载体参数的值（紧凑编码）原样透传，客户端不解码', () => {
  const compact = 'K1.Y2hhbm5lbD1xcl9ib290aCZjYW1wYWlnbj1zcHJpbmc';
  const raw = `https://m.example.com/scan?scene=${compact}`;
  assert.equal(extractRawScene(raw), compact);
  // 客户端拿到的仍是紧凑串本身，而不是解码后的 channel
  assert.ok(extractRawScene(raw).startsWith('K1.'));
  assert.ok(!extractRawScene(raw).includes('channel='));
});

test('整段就是紧凑编码串时原样返回', () => {
  const compact = 'K1.aGVsbG89d29ybGQ';
  assert.equal(extractRawScene(compact), compact);
});

test('扫码 API 返回对象 { result } 也能取出原始串', () => {
  assert.equal(
    extractRawScene({ result: 'pages/a?ch=scan01' }),
    'ch=scan01',
  );
});

test('启动参数 options.query 里的场景载体优先', () => {
  assert.equal(
    extractRawScene({ query: { scene: 'K1.AAA', channel: 'ignored' } }),
    'K1.AAA',
  );
});

test('buildVisitEvent 组装出会话标识 + 原始场景串 + 来源的上报契约', () => {
  const event = buildVisitEvent({
    sessionId: 'sess-001',
    scanResult: 'pages/landing?channel=qr_poster',
    referrer: '',
    ts: 1796660000000,
  });
  assert.deepEqual(event, {
    sessionId: 'sess-001',
    sceneRaw: 'channel=qr_poster',
    referrer: '',
    ts: 1796660000000,
  });
});

test('同一会话重复上报时客户端事件本身不做渠道判断', () => {
  const a = buildVisitEvent({ sessionId: 'sess-2', scanResult: 'pages/x?channel=qr' });
  const b = buildVisitEvent({ sessionId: 'sess-2', sceneRaw: a.sceneRaw });
  assert.equal(a.sceneRaw, b.sceneRaw);
  assert.equal(typeof a.sceneRaw, 'string');
});

test('客户端模块不再提供紧凑编码解码/编码函数（解码只在服务端 attribution）', async () => {
  const mod = await import('../src/scanentry.mjs');
  for (const name of ['decodeCompactScene', 'encodeCompactScene', 'decodeCompact', 'compactDecode']) {
    assert.equal(mod[name], undefined, `scanentry 不应导出 ${name}`);
  }
  assert.equal(typeof mod.extractRawScene, 'function');
  assert.equal(typeof mod.buildVisitEvent, 'function');
});

