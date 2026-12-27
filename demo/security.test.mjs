import test from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from './run-cli.mjs';

const example = { owner: 'demo@example.invalid', title: '示例内部任务', done: true };

test('成功时只打印统计值，丢弃合成的个人信息和任务标题', () => {
  const result = runCli(JSON.stringify([example]));
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { total: 1, done: 1, remaining: 0 });
});

test('格式错误时不回显原文或解析堆栈', () => {
  const result = runCli(example.owner);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /JSON/);
  assert.ok(!result.stderr.includes(example.owner));
  assert.doesNotMatch(result.stderr, /SyntaxError|\bat /);
});
