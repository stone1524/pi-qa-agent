import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { runSoak } from '../auto/soak.mjs'

function fixture(t, overrides = {}) {
  const root = resolve(tmpdir())
  const outDir = mkdtempSync(join(root, 'qa soak '))
  t.after(() => {
    assert.equal(dirname(resolve(outDir)), root)
    rmSync(outDir, {recursive:true, force:true, maxRetries:3})
  })
  return {outDir, durationSec:10, intervalMs:1, limits:{maxIterations:3}, ...overrides}
}

test('串行长测输出逐轮证据、执行器资源和客体堆趋势，不泄露原始结果', async t => {
  const args = fixture(t)
  const report = await runSoak({...args, run:async i => {
    await sleep(10)
    return {status:'PASS', metrics:{heapBytes:2000 + i, page:'DO_NOT_WRITE'}, details:'DO_NOT_WRITE'}
  }})
  assert.equal(report.status,'PASS')
  assert.equal(report.iterations,3)
  assert.equal(report.stopped,'iterations')
  assert.ok(report.p95Ms >= 1)
  assert.ok(report.runner.rss.firstBytes > 0)
  assert.ok(report.runner.cpuPercent >= 0)
  assert.equal(report.target.heap.growthBytes,2)
  assert.equal(report.target.heap.samples,3)
  const file = name => readFileSync(join(args.outDir,name),'utf8')
  const log = file('soak.ndjson')
  assert.doesNotMatch(log + file('soak.json'),/DO_NOT_WRITE/)
  const rows = log.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(rows.map(r => r.index),[1,2,3])
  assert.equal(Math.max(...rows.map(r => r.durationMs)), report.p95Ms)
  assert.deepEqual(JSON.parse(file('soak.json')), report)
  await assert.rejects(runSoak({...args, run:async () => ({status:'PASS'})}),/独立/)
})

test('单轮业务失败、异常退出、延迟超限和客体堆增长均留证', async t => {
  const report = await runSoak({...fixture(t), limits:{maxIterations:4, maxHeapGrowthBytes:2, maxP95Ms:0},
    run:async i => i === 2 ? {status:'PASS', exitCode:7} :
      {status:i === 1 ? 'FAIL' : 'PASS', metrics:{heapBytes:i * 10}}})
  assert.equal(report.status,'BLOCKED')
  assert.equal(report.failures,2)
  assert.ok(report.issues.includes('latency'))
  assert.ok(report.issues.includes('failures'))
  assert.ok(report.issues.includes('insufficient-heap-samples'))
  const growth = await runSoak({...fixture(t), limits:{maxIterations:3, maxHeapGrowthBytes:2},
    run:async i => ({status:'PASS', metrics:{heapBytes:30 * i}})})
  assert.equal(growth.status,'FAIL')
  assert.deepEqual(growth.issues,['target-heap-growth'])
})

test('单轮超时中止回调且不发起重叠轮次', async t => {
  const args = fixture(t)
  let calls = 0, aborted = false
  const report = await runSoak({...args, limits:{timeoutMs:35, maxIterations:5},
    run:async (_, signal) => {
      calls++
      signal.addEventListener('abort', () => { aborted = true })
      return new Promise(() => {})
    }})
  assert.equal(calls,1)
  assert.equal(aborted,true)
  assert.equal(report.status,'BLOCKED')
  assert.equal(report.timeouts,1)
  assert.equal(report.stopped,'timeout')
  assert.ok(readFileSync(join(args.outDir,'soak.ndjson'),'utf8').includes('"timeout"'))
})

test('中途主动取消与环境异常均形成阻塞报告', async t => {
  const c = new AbortController()
  const args = fixture(t)
  const cancelled = await runSoak({...args, signal:c.signal, run:async () => {
    c.abort()
    return {status:'PASS'}
  }})
  assert.equal(cancelled.status,'BLOCKED')
  assert.equal(cancelled.stopped,'aborted')
  const errors = fixture(t)
  const result = await runSoak({...errors, run:async () => { throw Error('PRIVATE_ERROR') }})
  assert.equal(result.status,'BLOCKED')
  assert.equal(result.exceptions,1)
  assert.doesNotMatch(readFileSync(join(errors.outDir,'soak.ndjson'),'utf8'),/PRIVATE_ERROR/)
})

test('支持按时间结束，允许明确容忍的间歇失败，拒绝错误配置', async t => {
  const result = await runSoak({...fixture(t), durationSec:0.05, intervalMs:1000,
    limits:{maxFailures:1}, run:async () => ({status:'PASS'})})
  assert.equal(result.status,'PASS')
  assert.equal(result.iterations,1)
  assert.equal(result.stopped,'duration')
  const occasional = await runSoak({...fixture(t), limits:{maxFailures:1,maxIterations:3},
    run:async i => ({status:i === 1 ? 'FAIL' : 'PASS'})})
  assert.equal(occasional.status,'PASS')
  assert.equal(occasional.failures,1)
  const failed = await runSoak({...fixture(t),limits:{maxFailures:3,maxIterations:3},run:async () => ({status:'FAIL'})})
  assert.equal(failed.status,'FAIL')
  await assert.rejects(runSoak({...fixture(t),limits:{maxFail:3},run:async () => ({status:'PASS'})}))
  await assert.rejects(runSoak({...fixture(t),intervalMs:-1,run:async () => ({status:'PASS'})}))
})
