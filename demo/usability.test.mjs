import test from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from './run-cli.mjs';

test('提示能定位错误，按照帮助中的例子可以重新提交成功', () => {
  const failed = runCli('[{"done":false},{"done":"是"}]');
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /第 2 条.*done.*true.*false.*--help/);

  const help = runCli('', '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /标准输入/);
  const sample = help.stdout.match(/输入示例：(.+)/)?.[1];
  assert.ok(sample, '帮助应包含可以直接使用的输入示例');

  const retry = runCli(sample);
  assert.equal(retry.status, 0);
  assert.deepEqual(JSON.parse(retry.stdout), { total: 2, done: 1, remaining: 1 });
});
