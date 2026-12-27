import assert from 'node:assert/strict'
import test from 'node:test'
import { validateMetrics, evaluateMetrics, percentile } from '../lib/metrics.mjs'

const rules = [
  { name: 'p95_ms', max: 100, unit: 'ms' },
  { name: 'success_rate', min: 0.99 },
  { name: 'permissions.unexpected', min: 0, max: 0, unit: '次' },
]

test('阈值含边界，按规则顺序输出，只保留声明的指标', () => {
  const values = { extra: '不应出现在报告中', 'permissions.unexpected': 0, success_rate: 0.99, p95_ms: 100 }
  assert.deepEqual(evaluateMetrics(rules, values), [
    { ...rules[0], value: 100, pass: true },
    { ...rules[1], value: 0.99, pass: true },
    { ...rules[2], value: 0, pass: true },
  ])
})

test('越界只标记失败，各指标独立判定', () => {
  const flags = (ms, rate, count) => evaluateMetrics(rules, {
    p95_ms: ms, success_rate: rate, 'permissions.unexpected': count,
  }).map(item => item.pass)
  assert.deepEqual(flags(101, 0.98, 1), [false, false, false])
  assert.deepEqual(flags(58, 1, -1), [true, true, false])
})

test('拒绝无效结构、字段拼写错误、重复或保留名称及错误阈值', () => {
  for (const invalid of [null, {}, [], [null], [[]], [new Date()], new Array(1), [rules[0], rules[0]]]) {
    assert.throws(() => validateMetrics(invalid))
  }
  for (const name of ['', 1, 'p95 ms', 'x\n', '1s', 'a'.repeat(65), '__proto__', 'constructor', 'prototype', 'toString']) {
    assert.throws(() => validateMetrics([{ name, max: 1 }]))
  }
  for (const bad of [{}, { max: 1, mim: 0 }, { min: 1, max: 0 }, { min: '0' }, { min: NaN },
    { max: Infinity }, { max: null }, { min: undefined, max: 1 }, { min: true }]) {
    assert.throws(() => validateMetrics([{ name: 'latency', ...bad }]))
  }
  for (const unit of [null, false, ' ', 'a\nb', 'm'.repeat(25)]) {
    assert.throws(() => validateMetrics([{ name: 'latency', max: 1, unit }]))
  }
})

test('缺值、非有限数、非对象、错误规则均无法绕过门禁，异常不回显输入', () => {
  const single = [rules[0]]
  for (const bad of [null, [], 2, new Date(), {}, Object.create({ p95_ms: 2 })]) {
    assert.throws(() => evaluateMetrics(single, bad))
  }
  for (const value of [null, '', '99', false, NaN, Infinity, -Infinity, {}, []]) {
    assert.throws(() => evaluateMetrics(single, { p95_ms: value }))
  }
  assert.throws(() => evaluateMetrics([], {}))
  assert.throws(() => evaluateMetrics(single, { p95_ms: 'private-content' }), error => !error.message.includes('private-content'))
  assert.throws(() => validateMetrics([{ name: 'private-content!', max: 1 }]), error => !error.message.includes('private-content'))
})

test('百分位使用最近秩且不修改输入顺序', () => {
  const samples = Object.freeze(Array.from({ length: 20 }, (_, i) => 20 - i))
  assert.equal(percentile(samples, 95), 19)
  assert.equal(percentile(samples, 95.1), 20)
  assert.equal(percentile(samples, 100), 20)
  assert.equal(percentile(samples, 0.01), 1)
  assert.equal(percentile([11, 2, -3, 40], 50), 2)
  assert.equal(percentile([4], 99), 4)
})

test('拒绝空样本、缺失样本、非数值和越界百分位', () => {
  for (const invalid of [null, [], new Array(2), [Infinity], [NaN], [1, '2']]) {
    assert.throws(() => percentile(invalid, 95))
  }
  for (const invalid of [0, -1, 100.1, NaN, Infinity, '95']) {
    assert.throws(() => percentile([1], invalid))
  }
})
