
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accept, withinLimit, compress, queue } from '../src/choosefile.mjs';

test('允许的类型通过', () => {
  assert.equal(accept({ name: 'a.png' }, ['png']).ok, true);
});
test('不允许的类型被拒', () => {
  assert.equal(accept({ name: 'a.exe' }, ['png']).ok, false);
});
test('扩展名转小写', () => {
  assert.equal(accept({ name: 'a.PNG' }, ['png']).ext, 'png');
});
test('小文件通过', () => {
  assert.equal(withinLimit({ size: 100 }).ok, true);
});
test('大文件被拒', () => {
  assert.equal(withinLimit({ size: 1e9 }).ok, false);
});
test('长边超限才压缩', () => {
  assert.equal(compress({ width: 3000, height: 2000 }).scaled, true);
});
test('压缩保持比例', () => {
  const r = compress({ width: 2560, height: 1280 });
  assert.equal(r.width / r.height, 2);
});
test('小图不压缩', () => {
  assert.equal(compress({ width: 100, height: 100 }).scaled, false);
});
test('队列保持顺序', () => {
  assert.equal(queue([{}, {}])[1].index, 1);
});
