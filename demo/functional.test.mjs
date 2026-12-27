import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from './summary.mjs';
import { runCli } from './run-cli.mjs';

test('空清单正常返回零值', () => {
  assert.deepEqual(summarize('[]'), { total: 0, done: 0, remaining: 0 });
});

test('通过标准输入统计全部任务，输出可供下游解析', () => {
  const result = runCli('[{"done":false},{"done":true},{"done":false}]');
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { total: 3, done: 1, remaining: 2 });
});
