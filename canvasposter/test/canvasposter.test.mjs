
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, wrap, order, ready, manifest, complete, deadline, lock, unlock, strategy } from '../src/canvasposter.mjs';

test('块纵向排列', () => {
  const r = layout({ width: 300 }, [{ height: 10 }, { height: 20 }]);
  assert.equal(r[1].y, 10);
});
test('块宽度等于画布', () => {
  assert.equal(layout({ width: 300 }, [{ height: 1 }])[0].width, 300);
});
test('中文按字换行', () => {
  assert.equal(wrap('一二三四五', 2).length, 3);
});
test('英文不劈词', () => {
  assert.deepEqual(wrap('hello world', 8), ['hello ', 'world']);
});
test('空串不换行', () => {
  assert.deepEqual(wrap('', 5), []);
});
test('按层级排序', () => {
  const r = order([{ z: 2 }, { z: 0 }]);
  assert.equal(r[0].z, 0);
});
test('资源齐全可导出', () => {
  assert.equal(ready([{ loaded: true }]).ok, true);
});
test('缺资源给出清单', () => {
  assert.deepEqual(ready([{ loaded: false, src: 'a.png' }]).missing, ['a.png']);
});

// 模板自声明：引用清单从模板里解析，不再人肉维护
test('清单来自模板声明', () => {
  const m = manifest([{ id: 't1', refs: { font: ['F.ttf'], image: ['p.png'], icon: ['i.woff'] } }]);
  assert.deepEqual(m.map((e) => e.key), ['font:F.ttf', 'image:p.png', 'icon:i.woff']);
});
test('清单顺序由模板加载顺序定出', () => {
  const a = manifest([{ id: 'a', refs: { image: ['1.png'] } }, { id: 'b', refs: { image: ['2.png'] } }]);
  const b = manifest([{ id: 'b', refs: { image: ['2.png'] } }, { id: 'a', refs: { image: ['1.png'] } }]);
  assert.deepEqual(a.map((e) => e.key), ['image:1.png', 'image:2.png']);
  assert.deepEqual(b.map((e) => e.key), ['image:2.png', 'image:1.png']);
});
test('同一资源多处引用只算一次', () => {
  const m = manifest([{ id: 'a', refs: { image: ['x.png'] } }, { id: 'b', refs: { image: ['x.png'] } }]);
  assert.equal(m.length, 1);
});

// 等待判据：三类资源就绪数都等于引用数
test('三类齐全才可开画', () => {
  const refs = manifest([{ id: 't', refs: { font: ['F'], image: ['P'], icon: ['I'] } }]);
  const r = complete(refs, [{ key: 'font:F', loaded: true }, { key: 'image:P', loaded: true }, { key: 'icon:I', loaded: true }]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.counts, { font: { ref: 1, ready: 1 }, image: { ref: 1, ready: 1 }, icon: { ref: 1, ready: 1 } });
});
test('缺字体不能开画', () => {
  const refs = manifest([{ id: 't', refs: { font: ['F'], image: ['P'], icon: ['I'] } }]);
  const r = complete(refs, [{ key: 'image:P', loaded: true }, { key: 'icon:I', loaded: true }]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ['font:F']);
});
test('缺图标字体不能开画', () => {
  const refs = manifest([{ id: 't', refs: { font: ['F'], image: ['P'], icon: ['I'] } }]);
  const r = complete(refs, [{ key: 'font:F', loaded: true }, { key: 'image:P', loaded: true }]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ['icon:I']);
});
test('一类缺一个就往下走会留空块', () => {
  const refs = manifest([{ id: 't', refs: { image: ['a.png', 'b.png'] } }]);
  const r = complete(refs, [{ key: 'image:a.png', loaded: true }]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.counts.image, { ref: 2, ready: 1 });
});
test('没有资源时可开画', () => {
  assert.equal(complete([], []).ok, true);
});
test('状态未知的资源不算就绪', () => {
  const refs = manifest([{ id: 't', refs: { image: ['p.png'] } }]);
  assert.equal(complete(refs, [{ key: 'image:p.png' }]).ok, false);
});
test('以字符串上报的就绪算数', () => {
  const refs = manifest([{ id: 't', refs: { font: ['F'] } }]);
  assert.equal(complete(refs, ['font:F']).ok, true);
});

// 超时：等待有上限，到点按缺省图出片
test('超时后按缺省图出片', () => {
  assert.deepEqual(deadline(5000, { maxMs: 3000 }), { proceed: true, fallback: true, elapsed: 5000 });
});
test('未超时继续等', () => {
  assert.equal(deadline(100, { maxMs: 3000 }).proceed, false);
});

// 导出锁：锁到整条绘制流程
test('无人持锁可导出', () => {
  assert.equal(lock(null, 'export-1').ok, true);
});
test('已有人持锁不能导出', () => {
  const r = lock('paint-1', 'export-1');
  assert.equal(r.ok, false);
  assert.equal(r.owner, 'paint-1');
});
test('同一次流程重复持锁可重入', () => {
  assert.equal(lock('export-1', 'export-1').ok, true);
});
test('只锁单个图层挡不住重绘', () => {
  assert.equal(lock(null, 'export-1', { scope: 'layer' }).ok, false);
});
test('持锁方可释放', () => {
  assert.deepEqual(unlock('export-1', 'export-1'), { ok: true, owner: null });
});
test('非持锁方不能释放', () => {
  assert.equal(unlock('paint-1', 'export-1').ok, false);
});

// 两条路：按能容忍的空块比例挑
test('缺少比例超过容忍就等齐再画', () => {
  assert.equal(strategy(0.5, { tolerable: 0.2 }).wait, true);
});
test('缺的在容忍范围内就边画边补', () => {
  assert.equal(strategy(0.1, { tolerable: 0.2 }).mode, 'paint');
});
