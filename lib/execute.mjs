import { spawn, spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { evaluateMetrics } from './metrics.mjs'

const windows = process.platform === 'win32'
export const exitCodes = { PASS: 0, FAIL: 1, BLOCKED: 2, REVIEW: 3 }

function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (windows) {
    const kill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    const result = spawnSync(kill, ['/pid', String(child.pid), '/t', '/f'],
      { windowsHide: true, timeout: 5000, stdio: 'ignore' })
    if (result.status === 0) return
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); return } catch {}
  }
  child.kill('SIGKILL')
}

function execute(c, cwd, file, verbose) {
  const [executable, ...args] = c.command
  const env = { ...process.env }
  delete env.QA_METRICS_FILE
  if (c.metrics) env.QA_METRICS_FILE = file
  const child = spawn(executable === 'node' ? process.execPath : executable, args, {
    cwd, env, shell: false, windowsHide: true, detached: !windows,
    stdio: verbose ? ['ignore', 'inherit', 'inherit'] : 'ignore'
  })
  return new Promise(resolve => {
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      stop(child)
    }, (c.timeoutSec ?? 120) * 1000)
    const abort = () => {
      stop(child)
      process.exit(130)
    }
    process.once('SIGINT', abort)
    process.once('SIGTERM', abort)
    function finish(value) {
      clearTimeout(timer)
      process.off('SIGINT', abort)
      process.off('SIGTERM', abort)
      resolve(value)
    }
    child.once('error', () => finish({ status: 'BLOCKED', detail: '无法启动或管理测试进程，请检查命令、权限和依赖。' }))
    child.once('close', code => {
      if (timedOut) finish({ status: 'BLOCKED', detail: '超过 ' + (c.timeoutSec ?? 120) + ' 秒时限。' })
      else if (code === null) finish({ status: 'BLOCKED', detail: '进程被中断。' })
      else finish({ status: code === 0 ? 'PASS' : 'FAIL', exitCode: code,
        detail: code === 0 ? '命令成功退出。' : '命令退出码 ' + code + '，请核对该项的独立测试输出。' })
    })
  })
}

function readMetrics(file, rules) {
  let values
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 65536) throw new Error()
    values = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('缺少有效指标文件，请将本轮结果以不超过 64 KiB 的 JSON 写入 QA_METRICS_FILE。')
  }
  return evaluateMetrics(rules, values)
}

async function check(c, root, verbose) {
  const { id, area, level, title } = c
  const row = { id, area, level, title, durationMs: 0 }
  if (!c.selected) return { ...row, status: 'NOT_RUN', detail: '仅在 ' + c.level + ' 及更高档运行。' }
  if (c.todo) return { ...row, status: 'BLOCKED', detail: c.todo }
  if (c.review) return { ...row, status: 'REVIEW', detail: c.review }
  const start = performance.now()
  let dir
  try {
    dir = mkdtempSync(join(tmpdir(), 'ai-qa-'))
    const file = join(dir, 'metrics.json')
    const result = await execute(c, root, file, verbose)
    Object.assign(row, result)
    if (result.status === 'PASS' && c.metrics) {
      try {
        row.metrics = readMetrics(file, c.metrics)
        if (row.metrics.some(m => !m.pass)) {
          row.status = 'FAIL'
          row.detail = '下列指标未全部达标。'
        } else row.detail = '命令成功退出，全部指标达标。'
      } catch (e) {
        row.status = 'BLOCKED'
        row.detail = e.message
      }
    }
  } catch {
    row.status = 'BLOCKED'
    row.detail = '准备临时目录或启动进程失败。'
  } finally {
    row.durationMs = Math.round(performance.now() - start)
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
  }
  return row
}

function revision(root) {
  const { stdout, status } = spawnSync('git', ['rev-parse', '--verify', 'HEAD'],
    { cwd: root, timeout: 3000, encoding: 'utf8', windowsHide: true })
  return status === 0 && /^[0-9a-f]{40,64}$/.test(stdout.trim()) ? stdout.trim() : null
}

export async function runPlan(plan, root, verbose) {
  const { checks, ...meta } = plan
  const startedAt = new Date().toISOString()
  const head = revision(root)
  const results = []
  for (const c of checks) {
    if (c.selected) console.log('→ ' + c.id + '  ' + c.title)
    const row = await check(c, root, verbose)
    if (c.selected) console.log('  ' + row.status + '  ' + row.detail)
    results.push(row)
  }
  const status = ['BLOCKED', 'FAIL', 'REVIEW'].find(s => results.some(row => row.status === s)) ?? 'PASS'
  return { ...meta, status, startedAt, finishedAt: new Date().toISOString(), head,
    platform: process.platform + ' ' + process.arch, node: process.version, results }
}
