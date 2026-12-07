
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, wrap, order, ready } from '../src/canvasposter.mjs';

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
