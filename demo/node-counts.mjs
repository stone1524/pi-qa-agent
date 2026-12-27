// 针对示例的 Node 测试文件。其他框架应读取各自的结果格式。
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const file = process.argv[2]
assert.match(file, /^[a-z]+\.test\.mjs$/)
const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], {
  encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
})
if (result.error) throw result.error
process.stdout.write(result.stdout)
process.stderr.write(result.stderr)
if (result.status !== 0) process.exit(result.status ?? 1)

const totals = Object.fromEntries(
  [...result.stdout.matchAll(/^# (tests|pass|skipped|todo) (\d+)\r?$/gm)].map(([, key, n]) => [key, Number(n)])
)
const counts = { passed: totals.pass, skipped: totals.skipped + totals.todo }
assert.equal(totals.tests, counts.passed + counts.skipped, '缺少完整的 TAP 测试计数')
if (process.env.QA_METRICS_FILE) writeFileSync(process.env.QA_METRICS_FILE, JSON.stringify(counts))
