import { closeSync, existsSync, lstatSync, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const allowed = new Set(['timeoutMs','maxIterations','maxFailures','maxP95Ms','maxRssGrowthBytes','maxHeapGrowthBytes'])
function checkInputs(durationSec, intervalMs, run, outDir, limits) {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > 31 * 86400 ||
      !Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 86400000 ||
      typeof run !== 'function' || typeof outDir !== 'string' || !outDir ||
      !limits || typeof limits !== 'object' || Array.isArray(limits)) throw Error('长测参数不合法')
  for (const [key, value] of Object.entries(limits)) {
    if (!allowed.has(key) || !Number.isSafeInteger(value) || value < 0 ||
        (key === 'timeoutMs' && (!value || value > 3600000)) ||
        (key === 'maxIterations' && !value)) throw Error('长测限制参数不合法')
  }
}

// 有界直方图，按最近秩返回桶的上界。默认时限下每桶 1 ms。
function latencyHistogram(timeoutMs) {
  const width = Math.max(1, Math.ceil(timeoutMs / 65536))
  const bins = new Float64Array(Math.ceil(timeoutMs / width) + 1)
  let n = 0
  return {
    width,
    add(ms) { bins[Math.min(bins.length - 1, Math.ceil(ms / width))]++; n++ },
    p95() {
      let rank = Math.ceil(n * 0.95)
      for (let i = 0; i < bins.length; i++) if ((rank -= bins[i]) <= 0) return i * width
    }
  }
}

function memoryTrend() {
  let samples = 0, firstBytes, peakBytes = 0, lastBytes
  return {
    add(bytes) {
      if (!Number.isSafeInteger(bytes) || bytes < 0) return
      if (samples === 0) firstBytes = bytes
      samples++
      peakBytes = Math.max(peakBytes, bytes)
      lastBytes = bytes
    },
    summary: () => samples ? {samples, firstBytes, peakBytes, lastBytes, growthBytes: lastBytes - firstBytes} : null
  }
}

// 单轮超时或取消后停止调度。未响应 AbortSignal 的工作不能由 Promise 强制回收。
async function timedRun(run, index, timeoutMs, signal) {
  const controller = new AbortController()
  const start = performance.now()
  const abort = () => controller.abort('aborted')
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs)
  const cancelled = new Promise(resolve => controller.signal.addEventListener('abort', resolve, { once: true }))
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const raw = await Promise.race([Promise.resolve().then(() => run(index, controller.signal)), cancelled])
    if (controller.signal.aborted) return {status:'BLOCKED', reason:controller.signal.reason}
    if (performance.now() - start > timeoutMs) return {status:'BLOCKED', reason:'timeout'}
    if (Number.isInteger(raw?.exitCode) && raw.exitCode !== 0)
      return {status:'FAIL', reason:'nonzero-exit', exitCode:raw.exitCode}
    if (!['PASS','FAIL','BLOCKED'].includes(raw?.status)) return {status:'BLOCKED', reason:'invalid-result'}
    const result = {status:raw.status}
    const heap = raw.metrics?.heapBytes
    if (Number.isSafeInteger(heap) && heap >= 0) result.heapBytes = heap
    return result
  } catch {
    return {status:'BLOCKED', reason:controller.signal.reason || 'exception'}
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

/** run(i, signal) 从第 1 轮开始。durationSec 控制发起新一轮的时限，末轮仍受 timeoutMs 限制。 */
export async function runSoak({durationSec, intervalMs = 1000, run, outDir, limits = {}, signal}) {
  checkInputs(durationSec, intervalMs, run, outDir, limits)
  const {timeoutMs = 30000, maxIterations = Infinity, maxFailures = 0} = limits
  const log = join(outDir, 'soak.ndjson'), summary = join(outDir, 'soak.json')
  mkdirSync(outDir, {recursive:true})
  if (lstatSync(outDir).isSymbolicLink() || existsSync(summary)) throw Error('请为长测准备独立的普通目录')
  const hist = latencyHistogram(timeoutMs), rss = memoryTrend(), heap = memoryTrend()
  const fd = openSync(log, 'wx')
  const startedAt = new Date().toISOString()
  const started = performance.now(), deadline = started + durationSec * 1000
  const cpu = process.cpuUsage()
  const count = {iterations:0, failures:0, blocked:0, timeouts:0, exceptions:0}
  let stopped = 'duration'
  rss.add(process.memoryUsage.rss())
  const memoryTimer = setInterval(() => rss.add(process.memoryUsage.rss()), 1000)
  try {
    while (count.iterations < maxIterations && (!count.iterations || performance.now() < deadline)) {
      if (signal?.aborted) { stopped = 'aborted'; break }
      const start = performance.now(), cpuStart = process.cpuUsage()
      const index = ++count.iterations
      const result = await timedRun(run, index, timeoutMs, signal)
      const elapsed = performance.now() - start
      const cpuDelta = process.cpuUsage(cpuStart)
      const runnerCpuUs = cpuDelta.user + cpuDelta.system
      const rssBytes = process.memoryUsage.rss()
      rss.add(rssBytes)
      heap.add(result.heapBytes)
      hist.add(elapsed)
      if (result.status === 'FAIL') count.failures++
      if (result.status === 'BLOCKED') count.blocked++
      if (result.reason === 'timeout') count.timeouts++
      if (result.reason === 'exception') count.exceptions++
      writeSync(fd, JSON.stringify({
        index, ...result, elapsedMs:Math.round(performance.now() - started),
        durationMs:Math.ceil(elapsed), runnerRssBytes:rssBytes,
        runnerCpuUs, runnerCpuPercent:Math.round(runnerCpuUs / Math.max(elapsed,0.001)) / 10
      }) + '\n')
      if (result.status === 'BLOCKED') { stopped = result.reason || 'blocked'; break }
      if (index >= maxIterations) { stopped = 'iterations'; break }
      if (performance.now() >= deadline) break
      // 即使间隔为 0 也交还事件循环，以响应取消和采样。
      const remaining = Math.max(0, deadline - performance.now())
      try { await sleep(Math.ceil(Math.min(intervalMs, remaining)), undefined, {signal}) }
      catch (e) { if (!signal?.aborted) throw e; stopped = 'aborted'; break }
      if (intervalMs >= remaining) break
    }
  } finally {
    clearInterval(memoryTimer)
    closeSync(fd)
  }
  const used = process.cpuUsage(cpu)
  const elapsedMs = Math.max(1, Math.round(performance.now() - started))
  rss.add(process.memoryUsage.rss())
  const runner = {cpuPercent:Math.round((used.user + used.system) / elapsedMs) / 10, rss:rss.summary()}
  const target = {heap:heap.summary()}
  const p95Ms = hist.p95()
  const issues = []
  if (count.failures > maxFailures || (count.iterations && count.iterations === count.failures)) issues.push('failures')
  if (p95Ms > limits.maxP95Ms) issues.push('latency')
  if (runner.rss.growthBytes > limits.maxRssGrowthBytes) issues.push('runner-rss-growth')
  const noHeap = limits.maxHeapGrowthBytes !== undefined &&
    (!target.heap || target.heap.samples < 2 || target.heap.samples !== count.iterations)
  if (noHeap) issues.push('insufficient-heap-samples')
  else if (target.heap?.growthBytes > limits.maxHeapGrowthBytes) issues.push('target-heap-growth')
  if (signal?.aborted) stopped = 'aborted'
  if (count.blocked || stopped === 'aborted') issues.push(stopped)
  const status = count.blocked || stopped === 'aborted' || noHeap ? 'BLOCKED' : issues.length ? 'FAIL' : 'PASS'
  const report = {status, startedAt, elapsedMs, ...count, p95Ms, p95ResolutionMs:hist.width,
    stopped, issues, runner, target, settings:{durationSec, intervalMs, timeoutMs, maxFailures, ...limits}}
  writeFileSync(summary, JSON.stringify(report, null, 2) + '\n', {flag:'wx'})
  return report
}
