import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../qa.mjs', import.meta.url))
const codes = { PASS: 0, FAIL: 1, BLOCKED: 2, REVIEW: 3 }
const script = code => ['node', '-e', code]
const ok = script('process.exit(0)')
const flow = { id: 'flow', area: 'functional', title: '主流程', level: 'smoke' }
const basic = { ...flow, command: ok, timeoutSec: 5 }
const manual = { ...flow, id: 'manual', review: '核对操作说明并记录结论' }
const pending = { ...flow, id: 'pending', todo: '等待接入测试' }
const fail = { ...flow, id: 'fail', command: script('process.exit(7)') }
const speed = {
  ...basic, id: 'speed', title: '响应时间', area: 'performance', level: 'ci',
  metrics: [{ name: 'p95_ms', max: 100, unit: 'ms' }],
}
const measure = n => script(`require("node:fs").writeFileSync(process.env.QA_METRICS_FILE, JSON.stringify({p95_ms:${n}}))`)
const ci = [basic, ...['security', 'usability'].map(area => ({ ...basic, id: area, area, level: 'ci' }))]

function invoke(cwd, args, code) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 20_000 })
  assert.ifError(result.error)
  assert.equal(result.status, code, result.stderr + result.stdout)
}

function project(t) {
  const base = resolve(tmpdir())
  const cwd = mkdtempSync(join(base, 'ai qa test '))
  t.after(() => {
    assert.equal(dirname(resolve(cwd)), base)
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  })
  invoke(cwd, [cli, 'init', cwd], 0)
  return cwd
}

function configure(cwd, checks) {
  writeFileSync(join(cwd, 'qa.config.json'), JSON.stringify({ version: 1, project: 'test', checks }))
}

function run(cwd, checks, expected, level = 'smoke') {
  configure(cwd, checks)
  const root = join(cwd, '.qa-reports')
  const folders = () => readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)
  const before = new Set(readdirSync(cwd).includes('.qa-reports') ? folders() : [])
  invoke(cwd, ['.qa/qa.mjs', 'run', level], codes[expected])
  const created = folders().filter(name => !before.has(name))
  assert.equal(created.length, 1)
  const read = ext => readFileSync(join(root, created[0], 'report.' + ext), 'utf8')
  const json = read('json')
  const html = read('html')
  assert.match(html, /<html\b/i)
  assert.doesNotMatch(json + html, /PRIVATE_(?:COMMAND|STDOUT|STDERR)/)
  const report = JSON.parse(json)
  assert.equal(report.level, level)
  assert.equal(report.status, expected)
  assert.ok(Array.isArray(report.results))
  const reviews = report.results.filter(r => r.status === 'REVIEW')
  const form = join(root, created[0], 'review.md')
  assert.equal(existsSync(form), reviews.length > 0)
  if (reviews.length) {
    const body = readFileSync(form, 'utf8')
    assert.ok(body.includes(report.configHash) && body.includes(report.startedAt))
    for (const row of reviews) assert.ok(body.includes(row.detail))
  }
  return Object.fromEntries(report.results.map(item => [item.id, item]))
}

test('新项目可预览，未接入检查不能放行，预览不执行项目命令', t => {
  const cwd = project(t)
  invoke(cwd, ['.qa/qa.mjs', 'plan', 'release'], 0)
  invoke(cwd, ['.qa/qa.mjs', 'run', 'ci'], 2)
  configure(cwd, [{ ...basic, command: script('require("node:fs").writeFileSync("ran","ok")') }])
  invoke(cwd, ['.qa/qa.mjs', 'plan', 'smoke'], 0)
  assert.equal(existsSync(join(cwd, 'ran')), false)
})

test('标题包含技术符号时，HTML 按文本显示，JSON 保留原始标题', t => {
  const cwd = project(t)
  const title = 'A < B & 1 > 0'
  const result = run(cwd, [{ ...basic, title }], 'PASS')
  assert.equal(result.flow.title, title)
  const root = join(cwd, '.qa-reports')
  const dir = readdirSync(root, { withFileTypes: true }).find(e => e.isDirectory())
  const html = readFileSync(join(root, dir.name, 'report.html'), 'utf8')
  assert.match(html, /A &lt; B &amp; 1 &gt; 0/)
})

test('重复初始化保留已有配置和运行器', t => {
  const cwd = project(t)
  const paths = ['qa.config.json', '.qa/qa.mjs'].map(name => join(cwd, name))
  for (const file of paths) writeFileSync(file, 'keep')
  invoke(cwd, [cli, 'init', cwd], 2)
  for (const file of paths) assert.equal(readFileSync(file, 'utf8'), 'keep')
})

test('逐级增加必测领域，未到档位的检查标为 NOT_RUN，人工验收保留待办', t => {
  const cwd = project(t)
  const checks = [
    ...ci, { ...speed, command: measure(100) },
    { ...basic, area: 'reliability', level: 'release', id: 'recovery' },
    { ...manual, area: 'compatibility', level: 'release' },
  ]
  const smoke = run(cwd, checks, 'PASS')
  assert.equal(smoke.flow.status, 'PASS')
  assert.equal(smoke.speed.status, 'NOT_RUN')
  const result = run(cwd, checks, 'PASS', 'ci')
  assert.equal(result.speed.metrics[0].value, 100)
  assert.equal(result.manual.status, 'NOT_RUN')
  assert.equal(run(cwd, checks, 'REVIEW', 'release').manual.status, 'REVIEW')
})

test('缺少必测领域或性能阈值时阻断', t => {
  const cwd = project(t)
  for (const checks of [[basic], [...ci, { ...speed, metrics: undefined }]]) {
    configure(cwd, checks)
    invoke(cwd, ['.qa/qa.mjs', 'run', 'ci'], 2)
  }
})

test('坏配置被拒绝，命令失败的报告不保留命令和原始输出', t => {
  const cwd = project(t)
  configure(cwd, [{ ...basic, todo: '重复声明' }])
  invoke(cwd, ['.qa/qa.mjs', 'run', 'smoke'], 2)
  const command = script('/* PRIVATE_COMMAND */ console.log("PRIVATE_STDOUT"); console.error("PRIVATE_STDERR"); process.exitCode=1')
  assert.equal(run(cwd, [{ ...flow, command }], 'FAIL').flow.status, 'FAIL')
})

test('指标越界判失败，下次缺少指标时阻断且不能复用旧结果', t => {
  const cwd = project(t)
  const bad = run(cwd, [...ci, { ...speed, command: measure(101) }], 'FAIL', 'ci')
  assert.equal(bad.speed.metrics[0].pass, false)
  assert.equal(run(cwd, [...ci, speed], 'BLOCKED', 'ci').speed.status, 'BLOCKED')
})

test('未接入优先于测试失败，失败优先于待人工验收', t => {
  const cwd = project(t)
  assert.equal(run(cwd, [manual, fail], 'FAIL').fail.status, 'FAIL')
  assert.equal(run(cwd, [manual, fail, pending], 'BLOCKED').pending.status, 'BLOCKED')
})

test('子进程启动失败或超时均阻断', t => {
  const cwd = project(t)
  for (const command of [['nonexistent-ai-qa-test-command'], script('setTimeout(() => {}, 10000)')]) {
    const result = run(cwd, [{ ...flow, command, timeoutSec: 1 }], 'BLOCKED')
    assert.equal(result.flow.status, 'BLOCKED')
  }
})
