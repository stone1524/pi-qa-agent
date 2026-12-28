import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { artifact, fixture } from './web-fixture.mjs'

test('页面脚本错误保留数量和阶段，不导出异常原文或控制台内容',async t=>{
  const app=await fixture(t,`<script>console.error('PRIVATE_CONSOLE');throw Error('PRIVATE_CRASH')</script>`)
  const r=await app.run('explore',{waitMs:100})
  assert.equal(r.status,'FAIL')
  assert.equal(r.issues[0].reason,'failed-errors')
  assert.equal(r.issues[0].evidence.js,1)
  assert.equal(r.issues[0].evidence.console,1)
  const html=readFileSync(r.file,'utf8')
  assert.match(html,/脚本异常 1/)
  assert.match(html,/控制台错误 1/)
  assert.doesNotMatch(html+JSON.stringify(r)+JSON.stringify(artifact(r)),/PRIVATE_/)
})

test('CLI 读取命名目标的等待和并发设置，CI 可以单独限制未尝试的动作', async t => {
  const app=await fixture(t,`<input type="checkbox" data-testid="first"><input type="checkbox" data-testid="second">`)
  const dir=join(app.root,'qa-targets')
  mkdirSync(dir)
  writeFileSync(join(dir,'limited.json'),JSON.stringify({
    target:{kind:'web',url:app.ref},waitMs:150,replayConcurrency:2,maxCases:2
  }))
  const file=join(app.root,'metrics.json')
  const cli=fileURLToPath(new URL('../auto.mjs',import.meta.url))
  const {stdout}=await promisify(execFile)(process.execPath,[cli,'explore','limited'],{
    cwd:app.root,windowsHide:true,timeout:30000,env:{...process.env,QA_METRICS_FILE:file}
  })
  const result=JSON.parse(stdout)
  assert.equal(result.status,'PASS')
  assert.equal(result.replayConcurrency,2)
  const metrics=JSON.parse(readFileSync(file,'utf8'))
  assert.equal(metrics.checks,2)
  assert.equal(metrics.executed,2)
  assert.equal(metrics.generated,2)
  assert.equal(metrics.unattempted_actions,1)
  assert.equal(metrics.coverage_limited,1)
  assert.equal(metrics.elapsed_ms,result.elapsedMs)
  assert.equal(metrics.replay_ms,result.replayMs)
  assert.equal(metrics.discovery_ms,result.discoveryMs)
})

test('准确区分用例预算、深度限制和刚好完成，报告只统计已观察到的动作', async t => {
  const app=await fixture(t, `<button data-testid="open" onclick="document.querySelector('#hidden').hidden=false">More</button>
    <input type="checkbox" data-testid="a"><input type="checkbox" id="hidden" data-testid="b" hidden>`)
  const limited=await app.run('explore',{maxCases:2,maxDepth:1})
  assert.equal(limited.capped,true)
  assert.deepEqual(limited.coverage,{
    discovered:3,attempted:1,remaining:2,limits:{cases:1,depth:1,steps:0},truncated:false
  })
  assert.deepEqual(artifact(limited).coverage,limited.coverage)
  const exact=await app.run('explore',{maxCases:4,maxDepth:2})
  assert.equal(exact.status,'PASS')
  assert.equal(exact.generated,4)
  assert.equal(exact.coverage.remaining,0)
  assert.equal(exact.capped,false)
  app.replace(Array.from({length:105},(_,i)=>'<input type="checkbox" data-testid="x'+i+'">').join(''))
  const scan=await app.run('scan')
  assert.equal(scan.available,105)
  assert.equal(scan.candidates.length,100)
  assert.equal(scan.omitted,5)
  assert.equal(scan.capped,true)
})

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
  assert.ok(first.issues[0].evidence.overflowPx >= 1900)
  assert.match(readFileSync(first.file,'utf8'),/横向溢出 [0-9]+ px/)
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

test('匿名候选提示可测试的行为，紧预算优先覆盖不同检查类型，保留 Pi 指定的顺序',async t=>{
  const inputs=Array.from({length:9},(_,i)=>'<input data-testid="plain'+i+'">').join('')
  const app=await fixture(t,inputs+`
    <label>PRIVATE_TITLE<input data-testid="required" required></label>
    <button data-testid="panel" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true')">More</button>
    <input type="checkbox" data-testid="flag">
    <select data-testid="color"><option value="">Pick</option><option value="green">PRIVATE_OPTION</option></select>`)
  const scan=await app.run('scan')
  assert.deepEqual(scan.candidates.slice(-4).map(c=>c.checks),[
    ['nativeValid','checkValue'],['expanded'],['toggle'],['checkChoice']
  ])
  assert.doesNotMatch(JSON.stringify(scan),/PRIVATE_|plain[0-9]|green|More/)
  const limited=await app.run('explore',{maxCases:5,waitMs:140})
  const suite=artifact(limited,'suite.json')
  assert.deepEqual(suite.cases.slice(1).map(c=>c.steps[0].id),['required','panel','plain0','flag'])
  assert.equal(limited.coverage.attempted,4)
  assert.equal(limited.coverage.remaining,10)
  const selected=await app.run('explore',{maxCases:3,prefer:[scan.candidates[1].key,scan.candidates[0].key]})
  assert.deepEqual(artifact(selected,'suite.json').cases.slice(1).map(c=>c.steps[0].id),['plain1','plain0'])
})

test('操作后控件标识不变也会保留控件树截断提示', async t=>{
  const app=await fixture(t,`<button data-testid="show" onclick="
    document.querySelector('output').textContent='Done';
    document.querySelector('section').innerHTML='<button hidden></button>'.repeat(610)">Show</button>
    <output data-testid="status">Starting</output><section></section>`)
  const result=await app.run('explore',{waitMs:150})
  assert.equal(result.status,'PASS')
  assert.equal(result.coverage.truncated,true)
  assert.equal(result.capped,true)
  assert.equal(result.coverage.remaining,0)
  assert.match(readFileSync(result.file,'utf8'),/控件树已截断/)
})
