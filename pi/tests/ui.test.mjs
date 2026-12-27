import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const cli = fileURLToPath(new URL('../ui.mjs', import.meta.url))
const execute = promisify(execFile)
const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <title>合成用例</title><link rel="icon" href="data:,">
  <label>合成标题<input id="title"></label>
  <button onclick="document.querySelector('output').textContent = document.querySelector('input').value">提交</button>
  <output data-testid="result">待提交</output>
  <a href="/after">下一步</a>
  <button onclick="location.href='/duplicate'">同名按钮</button>
  <button onclick="location.href='/duplicate'">同名按钮</button>
  <p>PRIVATE_TREE_MARKER</p></html>`
const next = { action: 'click', role: 'link', name: '下一步' }
const expectResult = text => ({ action: 'expect', id: 'result', text })

async function fixture(t, steps, options = {}) {
  const base = resolve(tmpdir())
  const cwd = mkdtempSync(join(base, 'pi qa web '))
  const requests = []
  const server = createServer((request, response) => {
    requests.push(request.url)
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(page)
  })
  t.after(async () => {
    if (server.listening) {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    }
    assert.equal(dirname(resolve(cwd)), base)
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/fixture`
  const target = { kind: 'web', channel: 'chrome', url }
  mkdirSync(join(cwd, 'qa-ui'))
  writeFileSync(join(cwd, 'qa-ui', 'submit.json'), JSON.stringify({ target, steps, ...options }))
  const env = { ...process.env }
  delete env.QA_METRICS_FILE
  async function run(args, expectedCode) {
    const result = await execute(process.execPath, [cli, ...args], {
      cwd, env, windowsHide: true, timeout: 30_000,
    }).then(output => ({ ...output, code: 0 }), error => error)
    assert.equal(result.code, expectedCode, result.stderr + result.stdout)
    return result
  }
  async function check(status) {
    const { stdout } = await run(['run', 'submit'], status === 'PASS' ? 0 : 1)
    const { file, ...report } = JSON.parse(stdout)
    assert.equal(report.id, 'submit')
    assert.equal(report.status, status)
    assert.equal(report.planned, steps.length)
    assert.equal(dirname(dirname(file)), join(cwd, '.qa-reports'))
    assert.deepEqual(readdirSync(dirname(file)).sort(), ['report.html','ui-result.json'])
    const html = readFileSync(join(dirname(file), 'report.html'), 'utf8')
    assert.ok(html.includes(status))
    assert.doesNotMatch(html, /PRIVATE_TREE_MARKER|SYNTHETIC_INPUT|合成标题|127\.0\.0\.1|\/fixture/)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), report)
    assert.doesNotMatch(stdout, /PRIVATE_TREE_MARKER|SYNTHETIC_INPUT|合成标题|127\.0\.0\.1|\/fixture/)
    return report.steps
  }
  return { run, check, requests, cwd }
}

test('命名用例可列出，在无头 Chrome 内读取控件树、填写、点击并断言，默认只保存结果', async t => {
  const { run, check, requests } = await fixture(t, [
    { action: 'tree' },
    { action: 'fill', role: 'textbox', name: '合成标题', value: 'SYNTHETIC_INPUT' },
    { action: 'click', role: 'button', name: '提交' },
    expectResult('SYNTHETIC_INPUT'),
    { action: 'layout' }, { action: 'errors' }, next,
  ])
  assert.deepEqual(JSON.parse((await run(['list'], 0)).stdout), ['submit'])
  assert.deepEqual(requests, [])
  const steps = await check('PASS')
  assert.equal(steps.length, 7)
  assert.ok(steps.every(s => s.status === 'PASS'))
  assert.ok(steps[0].count > 0)
  assert.ok(requests.includes('/fixture'))
  assert.ok(requests.includes('/after'))
})

test('观察模式只读取初态，明文控件树需要显式开启', async t => {
  for (const shareTree of [false,true]) {
    const { run, requests } = await fixture(t, [next], {shareTree})
    const { stdout } = await run(['observe','submit'], 0)
    assert.equal(stdout.includes('PRIVATE_TREE_MARKER'), shareTree)
    assert.ok(JSON.parse(stdout).count > 0)
    assert.ok(!requests.includes('/after'))
  }
})

test('OCR 参数错误时在访问页面之前阻止执行', async t => {
  const { run, requests } = await fixture(t, [next, {action:'ocr',text:'OK',language:'!'}])
  await run(['run','submit'], 2)
  assert.deepEqual(requests, [])
})

test('文字断言不符时失败，后续操作既不记录也不发请求', async t => {
  const { check, requests } = await fixture(t, [expectResult('错误文字'), next])
  const steps = await check('FAIL')
  assert.deepEqual(steps.map(s => [s.action, s.status]), [['expect', 'FAIL']])
  assert.ok(requests.includes('/fixture'))
  assert.ok(!requests.includes('/after'))
})

test('两个同名按钮不能静默任选一个', async t => {
  const { check, requests } = await fixture(t, [
    expectResult('待提交'), { action: 'click', role: 'button', name: '同名按钮' }, next,
  ])
  const steps = await check('FAIL')
  assert.deepEqual(steps.map(s => [s.action, s.status]), [['expect', 'PASS'], ['click', 'FAIL']])
  assert.ok(!requests.includes('/duplicate'))
  assert.ok(!requests.includes('/after'))
})

test('末步定位器配置有误时，整份用例在访问页面之前即被拒绝', async t => {
  const { run, requests, cwd } = await fixture(t, [next, { ...expectResult('待提交'), role: 'button', name: '提交' }])
  const { stderr } = await run(['run', 'submit'], 2)
  assert.match(stderr, /BLOCKED/)
  assert.deepEqual(requests, [])
  assert.equal(existsSync(join(cwd, '.qa-reports')), false)
})
