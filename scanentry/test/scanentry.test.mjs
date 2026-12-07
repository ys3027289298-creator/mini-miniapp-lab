
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scene, trusted, fallback } from '../src/scanentry.mjs';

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
