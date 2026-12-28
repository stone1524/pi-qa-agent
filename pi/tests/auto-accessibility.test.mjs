import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { artifact, fixture } from './web-fixture.mjs'

const clean='<title>Library</title><main><h1>Library</h1><button type="button" onclick="fetch(\'/click\')">Help</button></main>'

test('无障碍首屏检查不点击，区分规则和命中次数，排除私有区与页面原文', async t => {
  const app=await fixture(t,clean+`
    <button id="PRIVATE_ACTION"></button><button></button>
    <input id="PRIVATE_ID" value="PRIVATE_VALUE">
    <section data-qa-private><img src="data:," alt=""><button></button></section>`)
  const result=await app.run('a11y',{waitMs:200})
  assert.equal(result.status,'FAIL')
  assert.equal(result.executed,1)
  assert.equal(result.issues[0].reason,'failed-accessibility')
  assert.equal(result.accessibility.scans,1)
  const row=artifact(result).rows[0]
  const byId=new Map(row.accessibility.violations.map(rule=>[rule.id,rule]))
  assert.equal(byId.get('button-name').nodes,2)
  assert.equal(byId.get('label').nodes,1)
  assert.ok(row.accessibility.passedRules>0)
  assert.ok(Array.isArray(row.accessibility.incomplete))
  assert.ok(!app.requests.includes('/click'))
  assert.doesNotMatch(JSON.stringify([result,artifact(result),artifact(result,'suite.json')])+readFileSync(result.file,'utf8'),/PRIVATE_|\/click|<button\b/)
  assert.equal(result.history.open,1)
  app.replace(clean)
  const fixed=await app.run('retest')
  assert.equal(fixed.status,'PASS',JSON.stringify(fixed))
  assert.equal(fixed.changes.fixed,1)
  assert.equal(fixed.accessibility.scans,1)
  assert.equal(fixed.accessibility.violations,0)
  assert.ok(!app.requests.includes('/click'))
})

test('可选探索检查覆盖点击后的页面，默认不开启，独立重放与历史复验保留原断言', async t => {
  const page = label=>`<title>Library</title><main><h1>Library</h1>
    <button aria-expanded="false" data-testid="panel"
      onclick="this.setAttribute('aria-expanded','true');document.getElementById('next').hidden=false">More</button>
    <div id="next" hidden><button ${label}></button></div></main>`
  const app = await fixture(t,page(''))
  assert.equal((await app.run('a11y')).status,'PASS')
  const regular = await app.run('explore',{waitMs:160})
  assert.equal(regular.status,'PASS')
  assert.equal(regular.accessibility,undefined)
  const checked = await app.run('explore',{waitMs:160,accessibility:true})
  assert.equal(checked.status,'FAIL')
  assert.deepEqual(checked.accessibility,{planned:2,scans:2,violations:1,uniqueViolations:1,incomplete:0,rules:['button-name']})
  assert.equal(checked.counts.PASS,1)
  assert.equal(checked.issues[0].step,5)
  assert.equal(artifact(checked).rows[1].accessibility.violations[0].id,'button-name')
  const replay=await app.run('replay')
  assert.equal(replay.status,'FAIL')
  assert.equal(replay.changes.ongoing,1)
  app.replace(page('aria-label="Close"'))
  const fixed=await app.run('retest')
  assert.equal(fixed.status,'PASS',JSON.stringify(fixed))
  assert.equal(fixed.changes.fixed,1)
  await assert.rejects(app.run('explore',{accessibility:'false'}),/无障碍/)
})

test('颜色对比无法自动判定时提示人工复核，不登记缺陷，报告展示已扫描和遗漏次数',async t=>{
  const app=await fixture(t,clean+'<p style="background:linear-gradient(red,blue)">Uncertain contrast</p>')
  const result=await app.run('a11y')
  assert.equal(result.status,'REVIEW',JSON.stringify(result))
  assert.equal(result.history.open,0)
  assert.equal(result.issues[0].reason,'accessibility-review')
  assert.equal(result.accessibility.violations,0)
  assert.ok(result.accessibility.incomplete>=1)
  const view=readFileSync(result.file,'utf8')
  for(const text of ['无障碍检查','color-contrast','人工复核','扫描 1 / 1','自动检查']) assert.ok(view.includes(text),text)
  app.replace('<title>Library</title><main><h1>Library</h1><button></button></main>')
  const fail=await app.run('a11y')
  assert.match(readFileSync(fail.file,'utf8'),/button-name.+按钮.+名称/)
  const {formatSummary}=await import('../auto/report.mjs')
  const info=formatSummary(fail)
  assert.match(info,/无障碍.*违规 1.*button-name/)
  const overflow=await fixture(t,clean+'<div style="width:3300px">Overflow</div>')
  const partial=await overflow.run('explore',{accessibility:true,maxCases:2,waitMs:120})
  assert.equal(partial.status,'FAIL')
  assert.equal(partial.accessibility.scans,0)
  assert.equal(partial.accessibility.planned,2)
  assert.match(readFileSync(partial.file,'utf8'),/未扫描 2/)
})

test('取消任务后无障碍计划仍包含未调度的项目，报告标明所有缺口',async t=>{
  const controller=new AbortController()
  const html='<title>Library</title><main><h1>Library</h1><label>One<input data-testid="one"></label><label>Two<input data-testid="two"></label></main>'
  const app=await fixture(t,html)
  const first=await app.run('explore',{accessibility:true})
  assert.equal(first.status,'PASS')
  assert.equal(first.accessibility.scans,3)
  app.replace(()=>{controller.abort();return html})
  const cancelled=await app.run('replay',{},controller.signal)
  assert.equal(cancelled.status,'BLOCKED')
  assert.equal(cancelled.planned,3)
  assert.equal(cancelled.accessibility.planned,3)
  assert.equal(cancelled.accessibility.scans,0)
  assert.equal(cancelled.counts.FAIL,0)
  assert.match(readFileSync(cancelled.file,'utf8'),/未扫描 3/)
})

test('展开后延迟出现的无名按钮在无障碍扫描和复验时都能发现，等待不重复点击',async t=>{
  const page=label=>`<title>Library</title><main><h1>Library</h1>
    <button data-testid="menu" aria-expanded="false" onclick="fetch('/activated');this.setAttribute('aria-expanded','true');
      setTimeout(()=>document.querySelector('section').hidden=false,450)">More</button>
    <section hidden><button ${label}></button></section></main>`
  const app=await fixture(t,page(''))
  const result=await app.run('explore',{accessibility:true,waitMs:800})
  assert.equal(result.status,'FAIL')
  assert.deepEqual(result.accessibility.rules,['button-name'])
  assert.equal(app.requests.filter(path=>path==='/activated').length,2)
  const again=await app.run('retest',{waitMs:800})
  assert.equal(again.status,'FAIL')
  assert.equal(again.changes.ongoing,1)
  assert.equal(app.requests.filter(path=>path==='/activated').length,3)
  app.replace(page('aria-label="More details"'))
  const fixed=await app.run('retest',{waitMs:800})
  assert.equal(fixed.status,'PASS')
  assert.equal(fixed.changes.fixed,1)
  assert.equal(app.requests.filter(path=>path==='/activated').length,1)
})

test('同一个无名按钮跨用例重复出现时同时报告命中次数和不同的规则与定位组合',async t=>{
  const app=await fixture(t,`<title>Library</title><main><h1>Library</h1>
    <button id="PRIVATE_UNKNOWN"></button>
    <label>Title <input data-testid="book"></label>
    <label><input data-testid="all" type="checkbox">All</label></main>`)
  const result=await app.run('explore',{accessibility:true,waitMs:180})
  assert.equal(result.accessibility.scans,3)
  assert.equal(result.accessibility.violations,3)
  assert.equal(result.accessibility.uniqueViolations,1)
  assert.deepEqual(result.issues[0].rules,['button-name'])
  assert.equal(result.failureGroups.length,1)
  assert.doesNotMatch(JSON.stringify([result,artifact(result)]),/PRIVATE_UNKNOWN/)
  assert.match(readFileSync(result.file,'utf8'),/不同规则与定位组合 1/)
})
