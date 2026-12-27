import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { campaign } from '../auto/engine.mjs'

// 每次使用新的项目和随机本地端口，测试过程中只替换同一页面的合成内容。
async function fixture(t, html) {
  const base = resolve(tmpdir())
  const root = mkdtempSync(join(base, 'pi campaign '))
  const requests = []
  const server = createServer((req, res) => {
    requests.push(req.url)
    if (req.url !== '/') return res.writeHead(204).end()
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end('<!doctype html><html lang="en"><meta charset="utf-8"><link rel="icon" href="data:,">' + html + '</html>')
  })
  t.after(async () => {
    if (server.listening) {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    }
    assert.equal(dirname(resolve(root)), base)
    rmSync(root, { recursive:true, force:true, maxRetries:3 })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const ref = 'http://127.0.0.1:' + server.address().port + '/'
  return {
    root, requests,
    replace(next) { html = next; requests.length = 0 },
    run:(action,options={}) => campaign(root, { action, ref, ...options })
  }
}

function artifact(result, name = 'report.json') {
  return JSON.parse(readFileSync(join(dirname(result.file), name), 'utf8'))
}

function menu(ids) {
  const tags = ids.map(id => '<button aria-expanded="false" data-testid="' + id +
    '" onclick="fetch(\'/more\');this.setAttribute(\'aria-expanded\',\'true\');document.querySelector(\'#help\').hidden=false">More</button>')
  return '<body>' + tags.join('') +
    '<button hidden id="help" data-testid="help" aria-expanded="false" onclick="fetch(\'/help\');this.setAttribute(\'aria-expanded\',\'true\')">Help</button></body>'
}

test('Chrome 从空项目探索二级控件，唯一定位变化待复核，歧义时停止操作', async t => {
  const app = await fixture(t, menu(['original']))
  assert.deepEqual(readdirSync(app.root), [])
  const first = await app.run('explore')
  assert.equal(first.status, 'PASS', JSON.stringify(first))
  assert.ok(first.generated >= 3 && first.states >= 2 && first.transitions >= 1)
  assert.equal(first.counts.PASS,first.generated)
  const suite = artifact(first, 'suite.json')
  const deep = suite.cases.find(c => c.steps.some(s => s.action === 'click' && s.id === 'help'))
  assert.ok(deep?.steps.some(s => s.action === 'click' && s.id === 'original'))
  assert.ok(app.requests.includes('/help'), '实际点击了隐藏的第二层控件')

  app.replace(menu(['version-two']))
  const repaired = await app.run('replay')
  assert.equal(repaired.status, 'REVIEW', JSON.stringify(repaired))
  const adjusted = artifact(repaired).rows.find(r => r.id === deep.id)
  assert.equal(adjusted.status,'REVIEW')
  assert.ok(adjusted.repairs.some(r => r.from === 'original' && r.to.id === 'version-two'))
  assert.ok(app.requests.includes('/help'))
  assert.deepEqual(artifact(repaired,'suite.json').cases, suite.cases, '不把修复建议直接改写为既定期望')

  app.replace(menu(['another', 'version-two']))
  const ambiguous = await app.run('replay')
  assert.equal(ambiguous.status, 'FAIL', JSON.stringify(ambiguous))
  assert.ok(ambiguous.issues.some(r => r.id === deep.id && r.step === 1))
  assert.ok(!app.requests.includes('/more') && !app.requests.includes('/help'))
})

test('Chrome 检出内容水平溢出，修复后复验保留记录，再次发生时重开', async t => {
  const overflow = '<body><div style="width:3000px">Layout</div></body>'
  const app = await fixture(t, overflow)
  const first = await app.run('explore')
  assert.equal(first.status,'FAIL',JSON.stringify(first))
  assert.equal(first.issues[0].reason,'failed-layout')
  const [failure] = (await app.run('history')).history
  assert.equal(failure.state,'open')
  assert.equal(failure.failures,1)

  app.replace('<body>Layout</body>')
  const replay = await app.run('regress')
  assert.equal(replay.status,'PASS',JSON.stringify(replay))
  assert.equal(replay.history.fixed,1)
  const [fixed] = (await app.run('history')).history
  assert.equal(fixed.caseId,failure.caseId)
  assert.equal(fixed.state,'fixed')

  app.replace(overflow)
  const again = await app.run('regress')
  assert.equal(again.status,'FAIL')
  const [reopened] = (await app.run('history')).history
  assert.equal(reopened.reopens,1)
  assert.equal(reopened.failures,2)
  assert.equal(reopened.state,'open')
})

test('Chrome 视觉基线只能首次创建，重复记录不能掩盖画面回退', async t => {
  const app = await fixture(t, '<body style="background:#112233">Example</body>')
  const captured = await app.run('record')
  assert.equal(captured.status,'RECORDED',JSON.stringify(captured))
  const baseline = artifact(captured).visual.baselineFile
  const before = readFileSync(baseline)
  const same = await app.run('compare')
  assert.equal(same.status,'PASS',JSON.stringify(same))
  assert.equal(same.changed,0)

  app.replace('<body style="background:#fedcba">Example</body>')
  assert.equal((await app.run('record')).status,'BLOCKED')
  assert.deepEqual(readFileSync(baseline),before)
  const diff = await app.run('compare')
  assert.equal(diff.status,'FAIL',JSON.stringify(diff))
  assert.ok(diff.ratio > 0.9 && diff.changed > 0)
  assert.ok(readFileSync(artifact(diff).visual.diffFile).length > 100)
  assert.match(readFileSync(diff.file,'utf8'),/href="\.\/novice-initial.diff.png"/)
  assert.deepEqual(readFileSync(baseline),before)
})

test('跨项目带走失败模式，不带原始目标和控件，窄屏触发独立回归', async t=>{
  const a=await fixture(t,'<body><div style="width:3000px">FIRST_PROJECT</div></body>')
  await a.run('explore')
  const patterns=join(a.root,'.qa-auto','qa-patterns.json')
  assert.deepEqual(JSON.parse(readFileSync(patterns,'utf8')),{version:1,checks:['narrow-layout']})
  const b=await fixture(t,'<meta name="viewport" content="width=device-width,initial-scale=1"><div style="width:700px">Other</div>')
  copyFileSync(patterns,join(b.root,'qa-patterns.json'))
  const report=await b.run('explore')
  assert.equal(report.status,'FAIL')
  assert.equal(report.counts.PASS,1)
  assert.ok(report.issues.some(s=>s.device==='narrow320' && s.reason==='failed-layout'))
})

test('空候选不会将静态页面宣称为交互通过，敏感操作不发起请求', async t=>{
  const a=await fixture(t,`<button onclick="fetch('/unsafe')">Delete</button><form><input type="password"><button>Save</button></form>`)
  const result=await a.run('explore')
  assert.equal(result.status,'REVIEW')
  assert.equal(result.generated,1)
  assert.ok(!a.requests.includes('/unsafe'))
  assert.equal((await a.run('replay')).status,'REVIEW')
})

test('AI 指定的候选优先执行，未请求共享时不返回标签原文', async t=>{
  const a=await fixture(t,`<body><label><input type="checkbox" data-testid="a">First</label><button data-testid="b" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true')">Help</button>`)
  const plan=await a.run('scan')
  assert.equal(plan.candidates.length,2)
  assert.ok(!JSON.stringify(plan).includes('Help'))
  const result=await a.run('explore',{maxCases:2,prefer:[plan.candidates[1].key]})
  assert.equal(result.status,'PASS')
  assert.equal(artifact(result,'suite.json').cases[1].steps[0].id,'b')
  assert.equal(result.capped,true)
})

test('异步反馈仅作为可复验的状态变化，不保留状态文本', async t=>{
  const a=await fixture(t,`<button data-testid="test" onclick="setTimeout(()=>document.querySelector('output').textContent='PRIVATE_LABEL',210)">Preview</button><output>Ready</output>`)
  const result=await a.run('explore')
  assert.equal(result.status,'PASS')
  const data=artifact(result,'suite.json')
  assert.ok(data.cases.some(c=>c.steps.some(s=>s.action==='feedback')))
  assert.ok(!JSON.stringify(data).includes('PRIVATE_LABEL'))
})
