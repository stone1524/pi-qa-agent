import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from './summary.mjs';
import { runCli } from './run-cli.mjs';

test('中断、结构错误和缺字段的批次均失败，随后调用仍能独立统计', () => {
  for (const input of ['[', 'null', '{}', '[null]', '[{}]', '[{"done":1}]']) {
    assert.throws(() => summarize(input), TypeError);
    assert.deepEqual(summarize('[{"done":false}]'), { total: 1, done: 0, remaining: 1 });
  }
});

test('批次末尾有错误时不输出部分结果', () => {
  const result = runCli('[{"done":true},{}]');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
});
