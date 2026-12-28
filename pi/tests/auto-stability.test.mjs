import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {readHistory,recordResult} from '../auto/history.mjs'
import {formatSummary} from '../auto/report.mjs'
import {XMLParser} from 'fast-xml-parser'
import {artifact,fixture} from './web-fixture.mjs'

const checkbox=(onclick='',cover=false)=>'<input type="checkbox" data-testid="flag" onclick="'+onclick+'">'+
  (cover?'<div style="position:fixed;inset:0;z-index:10"></div>':'')
const broken='event.preventDefault()'
const opts={waitMs:180,replayConcurrency:3}

// 遮挡层阻止 Playwright 派发输入，控件本身存在且可见。不能由执行器超时推断控件状态。
test('并行重放的操作超时只阻塞当前用例，不伪造新缺陷，也不掩盖其他控件的真实失败',async t=>{
  const other='<input type="checkbox" data-testid="second" style="margin-left:150px" onclick="event.preventDefault()">'
  const app=await fixture(t,checkbox()+other)
  const first=await app.run('explore',opts)
  assert.equal(first.history.open,1)
  app.replace(checkbox("fetch('/unexpected')")+other+'<div style="position:fixed;top:0;left:0;width:70px;height:70px;z-index:1"></div>')
  const mixed=await app.run('replay',opts)
  assert.equal(mixed.history.open,1,JSON.stringify(mixed))
  assert.deepEqual(mixed.counts,{PASS:1,FAIL:1,BLOCKED:1,REVIEW:0})
  assert.equal(mixed.changes.new,0)
  assert.equal(mixed.changes.ongoing,1)
  assert.equal(mixed.groupCount,1)
  const row=artifact(mixed).rows.find(r=>r.status==='BLOCKED')
  assert.equal(row.diagnostic,'action-timeout')
  assert.equal(row.step,1)
  assert.equal(row.timeline.length,1)
  assert.equal(row.timeline[0].status,'BLOCKED')
  assert.equal(row.timeline[0].diagnostic,row.diagnostic)
  assert.equal(app.requests.includes('/unexpected'),false)
  assert.match(readFileSync(mixed.file,'utf8'),/操作超时/)
  const xml=readFileSync(mixed.junit,'utf8')
  assert.match(xml,/<error [^>]*操作超时/)
  assert.doesNotMatch(xml,/data-testid|\/unexpected|locator\.click/)
  assert.equal((await app.run('history')).history[0].failures,2)
})

test('初探受阻且复跑通过时保留阻塞证据，不能登记缺陷或把受阻判作结果不一致',async t=>{
  const app=await fixture(t,requests=>checkbox("fetch('/clicked')",requests.filter(r=>r==='/').length===2))
  const r=await app.run('explore',opts)
  assert.equal(r.history.open,0,JSON.stringify(r))
  assert.equal(r.status,'BLOCKED')
  assert.equal(r.changes.inconsistent,0)
  assert.equal(r.groupCount,0)
  const row=artifact(r).rows.find(r=>r.kind==='activate')
  assert.equal(row.probeStatus,'BLOCKED')
  assert.equal(row.replayStatus,'PASS')
  assert.equal(row.diagnostic,'action-timeout')
  assert.equal(app.requests.filter(r=>r==='/clicked').length,1)
})

test('补测与原路径停在相同的首个失败时保留执行明细，历史只登记和累计一次',async t=>{
  const app=await fixture(t,checkbox(broken))
  const first=await app.run('explore',opts)
  assert.equal(first.history.open,1)
  for (const replayConcurrency of [3,1]) {
    const next=await app.run('explore',{...opts,replayConcurrency})
    assert.equal(next.history.open,1,JSON.stringify(next))
    assert.equal(next.counts.FAIL,2)
    assert.equal(next.changes.new,0)
    assert.equal(next.changes.ongoing,1)
    assert.equal(next.changes.duplicate,1)
    assert.equal(next.changes.untracked,0)
    assert.equal(next.recordedFailures,1)
    const report=artifact(next)
    assert.equal(report.recordedFailures,1)
    assert.deepEqual(report.counts,next.counts)
    for (const text of [formatSummary(next),readFileSync(next.file,'utf8')])
      assert.match(text,/2 次失败执行，计入 1 条缺陷/)
    const xml=new XMLParser({ignoreAttributes:false,attributeNamePrefix:''}).parse(readFileSync(next.junit,'utf8'))
    const {failures,properties}=xml.testsuites.testsuite
    assert.equal(failures,'2')
    assert.deepEqual(Object.fromEntries(properties.property.map(p=>[p.name,p.value])),{
      'pi.qa.recordedFailures':'1','pi.qa.duplicate':'1','pi.qa.untracked':'0'
    })
    const rows=report.rows.filter(r=>r.status==='FAIL')
    assert.deepEqual(rows.map(r=>r.change),['ongoing','duplicate'])
    assert.deepEqual(rows.map(r=>r.step),[2,2])
    assert.equal(next.failureGroups[0].count,2)
    assert.match(readFileSync(next.file,'utf8'),/同一失败/)
  }
  const list=(await app.run('history')).history
  assert.equal(list.length,1)
  assert.equal(list[0].failures,3)
  app.replace(checkbox())
  const fixed=await app.run('retest',opts)
  assert.equal(fixed.executed,1)
  assert.equal(fixed.recordedFailures,0)
  assert.deepEqual(fixed.history,{open:0,fixed:1})
  // 第一次切换正常，第二次才失败。这条路径必须独立登记。
  app.replace(checkbox('if(!this.checked)event.preventDefault()'))
  const second=await app.run('explore',opts)
  assert.deepEqual(second.history,{open:1,fixed:1})
  assert.equal(second.changes.new,1)
  assert.equal(second.issues[0].step,4)
  assert.equal(second.issues[0].change,'new')
})

test('两个同目标任务重叠时只报告一次首次失败，两次观察均保留',async t=>{
  const app=await fixture(t,checkbox())
  const before=await app.run('explore',opts)
  assert.equal(before.status,'PASS')
  app.replace(checkbox(broken))
  const runs=await Promise.all([app.run('replay',opts),app.run('replay',opts)])
  assert.deepEqual(runs.map(r=>r.status),['FAIL','FAIL'])
  assert.equal(runs.reduce((sum,r)=>sum+r.changes.new,0),1)
  assert.equal(runs.reduce((sum,r)=>sum+r.changes.ongoing,0),1)
  const records=(await app.run('history')).history
  assert.equal(records.length,1)
  assert.equal(records[0].failures,2)
})

test('从旧快照出发的通过不能覆盖另一个进程刚提交的失败',async t=>{
  const app=await fixture(t,checkbox(broken))
  const first=await app.run('explore',opts)
  const [record]=readHistory(join(app.root,'.qa-auto',first.targetId),first.targetId)
  let newFailure
  app.replace(()=>{
    // 第一次导航发生时，此轮已读取计划。模拟另一个写入方先完成这条路径。
    newFailure??=recordResult(join(app.root,'.qa-auto',first.targetId),{...record,status:'FAIL'})
    return checkbox()
  })
  const older=await app.run('retest',opts)
  assert.equal(newFailure.failures,2)
  assert.equal(older.history.open,1)
  assert.equal(older.status,'REVIEW')
  assert.equal(older.changes.fixed,0)
  assert.equal(older.issues[0].reason,'concurrent-failure')
  assert.equal(artifact(older).rows[0].timeline.at(-1).status,'PASS')
  const confirmed=await app.run('retest',opts)
  assert.equal(confirmed.status,'PASS')
  assert.equal(confirmed.changes.fixed,1)
})

test('同一用例一个阶段超时、另一阶段确认失败时，分别保留真实缺陷和阻塞步骤',async t=>{
  for (const phase of ['probe','replay']) {
    const app=await fixture(t,requests=>{
      const attempt=requests.filter(r=>r==='/').length
      // 固定请求顺序，依次为扫描、初探、页面检查、普通切换、重复切换补测。
      const covered=phase==='probe'?attempt===2:attempt===4
      return checkbox(covered?'':broken,covered)
    })
    writeFileSync(join(app.root,'qa-patterns.json'),JSON.stringify({version:1,checks:['repeated-toggle']}))
    const result=await app.run('explore',{...opts,replayConcurrency:1})
    assert.equal(result.status,'FAIL')
    assert.equal(result.counts.FAIL,2)
    assert.equal(result.changes.duplicate,1,JSON.stringify(result.issues))
    assert.equal(result.changes.new,1)
    assert.equal(result.changes.inconsistent,0)
    assert.equal(result.history.open,1)
    const issue=result.issues[0]
    assert.equal(issue.step,2)
    assert.equal(issue.diagnostic,'state-mismatch')
    assert.equal(result.issues[1].duplicateOf,issue.id)
    const [record]=(await app.run('history')).history
    assert.equal(record.reason,'failed-toggle')
    assert.equal(record.failures,1)
    assert.deepEqual(issue.interruption,{phase,step:1,reason:'action-click',diagnostic:'action-timeout'},JSON.stringify(issue))
    const xml=readFileSync(result.junit,'utf8')
    assert.match(xml,/状态未达到预期/)
    assert.match(xml,phase==='probe'?/初探第 1 步.*操作超时/:/复跑第 1 步.*操作超时/)
  }
})

test('增减后续无障碍检查不重复登记同一前置失败，优先更新已核实的原路径',async t=>{
  const form=handler=>'<title>Form</title>'+checkbox(handler).replace('type=','aria-label="Option" type=')
  const app=await fixture(t,form(broken))
  const initial=await app.run('explore',opts)
  assert.equal(initial.history.open,1)
  const prior=initial.issues[0].id
  const expanded=await app.run('explore',{...opts,accessibility:true})
  assert.equal(expanded.history.open,1,JSON.stringify(expanded))
  assert.equal(expanded.changes.new,0)
  assert.equal(expanded.changes.ongoing,1)
  assert.equal(expanded.changes.duplicate,2)
  assert.equal(expanded.counts.FAIL,3)
  assert.equal(expanded.issues.find(r=>r.change==='ongoing').id,prior)
  assert.ok(expanded.issues.filter(r=>r.change==='duplicate').every(r=>r.duplicateOf===prior))
  assert.equal((await app.run('history')).history[0].failures,2)
  const independent=await app.run('replay',opts)
  assert.equal(independent.history.open,1,JSON.stringify(independent))
  assert.equal(independent.changes.ongoing,1)
  assert.equal(independent.changes.new,0)
  assert.equal(independent.issues[0].historyCaseId,prior)
  const [record]=(await app.run('history')).history
  assert.equal(record.caseId,prior)
  assert.equal(record.failedStep,2)
  assert.equal(record.failures,3)
  app.replace(form(''))
  assert.equal((await app.run('retest',opts)).changes.fixed,1)
})

test('并行首探使用不同后续检查时，首个失败相同也只创建一条历史记录',async t=>{
  const app=await fixture(t,'<title>Form</title>'+checkbox(broken).replace('type=','aria-label="Option" type='))
  const runs=await Promise.all([app.run('explore',opts),app.run('explore',{...opts,accessibility:true})])
  assert.ok(runs.every(r=>r.status==='FAIL' && r.counts.FAIL===1))
  const history=(await app.run('history')).history
  assert.equal(history.length,1,JSON.stringify(history))
  assert.equal(history[0].failures,2)
  assert.equal(runs.reduce((n,r)=>n+r.changes.new,0),1)
  assert.equal(runs.reduce((n,r)=>n+r.changes.ongoing,0),1)
})

test('套件中只有属性顺序不同的同一步骤只执行一次，不重复记录失败次数',async t=>{
  const app=await fixture(t,checkbox())
  const initial=await app.run('explore',opts)
  const file=join(app.root,'.qa-auto',initial.targetId,'suite-novice.json')
  const suite=JSON.parse(readFileSync(file,'utf8'))
  const original=suite.cases.find(c=>c.kind==='activate')
  const reordered=original.steps.map(step=>Object.fromEntries(Object.entries(step).reverse()))
  suite.cases.push({...original,id:'reordered',steps:reordered})
  writeFileSync(file,JSON.stringify(suite))
  app.replace(checkbox("event.preventDefault();fetch('/once')"))
  const result=await app.run('replay',opts)
  assert.equal(result.counts.FAIL,1,JSON.stringify(result))
  assert.equal(result.checks,2)
  assert.equal(app.requests.filter(url=>url==='/once').length,1)
  const records=(await app.run('history')).history
  assert.equal(records.length,1)
  assert.equal(records[0].failures,1)
})

test('输入框无法按 Tab 到达时，焦点补测和原用例只登记一次',async t=>{
  const app=await fixture(t,'<input tabindex="-1" data-testid="field">')
  const options={...opts,profile:'keyboard'}
  const first=await app.run('explore',options)
  assert.equal(first.history.open,1)
  const again=await app.run('explore',options)
  assert.equal(again.counts.FAIL,2)
  assert.equal(again.history.open,1,JSON.stringify(again.issues))
  assert.equal(again.changes.duplicate,1)
  assert.equal(again.changes.ongoing,1)
  assert.ok(again.issues.every(r=>r.diagnostic==='focus-unreached'))
  assert.match(readFileSync(again.junit,'utf8'),/15 次 Tab/)
  assert.equal((await app.run('history')).history[0].failures,2)
})

test('已调度的旧路径受阻时，补测明确观察到同一个失败仍只累计原记录',async t=>{
  const form=covered=>'<title>Form</title>'+checkbox(broken,covered).replace('type=','aria-label="Option" type=')
  const app=await fixture(t,form(false))
  const first=await app.run('explore',opts)
  const previous=first.issues[0].id
  // 串行发送请求来固定受阻对象。原历史排在扫描、初探、页面、普通交互和补测之后。
  app.replace(requests=>form(requests.filter(path=>path==='/').length===6))
  const expanded=await app.run('explore',{...opts,accessibility:true,replayConcurrency:1})
  const blocked=expanded.issues.find(row=>row.id===previous)
  assert.equal(blocked.status,'BLOCKED',JSON.stringify(expanded.issues))
  assert.equal(blocked.diagnostic,'action-timeout')
  assert.equal(expanded.counts.FAIL,2)
  assert.equal(expanded.history.open,1,JSON.stringify(expanded.issues))
  assert.equal(expanded.changes.ongoing,1)
  assert.equal(expanded.changes.duplicate,1)
  assert.equal(expanded.issues.find(row=>row.change==='ongoing').historyCaseId,previous)
  const [record]=(await app.run('history')).history
  assert.equal(record.caseId,previous)
  assert.equal(record.failures,2)
})

test('相同视口的相同溢出合并一次，窄屏独立计数，复验确实采用保存的容差',async t=>{
  const app=await fixture(t,'<title>Form</title><div style="width:3000px">Test</div>')
  const first=await app.run('explore',opts)
  assert.equal(first.history.open,1)
  const again=await app.run('explore',{...opts,accessibility:true})
  assert.equal(again.counts.FAIL,3,JSON.stringify(again.issues))
  assert.equal(again.history.open,2)
  assert.equal(again.changes.duplicate,1)
  assert.equal(again.changes.new,1)
  assert.equal(again.changes.ongoing,1)
  assert.deepEqual(again.issues.filter(row=>row.change==='new').map(row=>row.device),['narrow320'])
  const file=join(app.root,'.qa-auto',first.targetId,'suite-novice.json')
  const suite=JSON.parse(readFileSync(file,'utf8'))
  suite.cases=[{id:'strict',steps:[{action:'layout',tolerance:1}]},
    {id:'lenient',steps:[{action:'layout',tolerance:2500}]}]
  writeFileSync(file,JSON.stringify(suite))
  const replay=await app.run('replay',opts)
  assert.equal(replay.counts.PASS,1)
  assert.equal(replay.counts.FAIL,1)
  assert.equal(replay.issues[0].id,'strict')
  assert.equal(replay.changes.duplicate,0)
})

test('同一路径未观察到反馈时只累计一次，保留每次执行且不输出反馈文本',async t=>{
  const html=handler=>'<button data-testid="test" onclick="'+handler+'">Preview</button><output>PRIVATE_BEFORE</output>'
  const app=await fixture(t,html("document.querySelector('output').textContent='PRIVATE_AFTER'"))
  const first=await app.run('explore',opts)
  assert.equal(first.status,'PASS')
  const file=join(app.root,'.qa-auto',first.targetId,'suite-novice.json')
  const suite=JSON.parse(readFileSync(file,'utf8'))
  const original=suite.cases.find(c=>c.steps.some(s=>s.action==='feedback'))
  suite.cases=[original,{...original,id:'short',steps:original.steps.slice(0,2)}]
  writeFileSync(file,JSON.stringify(suite))
  app.replace(html(''))
  const replay=await app.run('replay',opts)
  assert.equal(replay.counts.FAIL,2)
  assert.equal(replay.history.open,1)
  assert.equal(replay.changes.duplicate,1)
  assert.ok(replay.issues.every(r=>r.diagnostic==='feedback-unchanged'))
  assert.doesNotMatch(JSON.stringify(artifact(replay)),/PRIVATE_/)
})

test('原路径已越过上次缺失的控件，在下一步与补测同时失败时，仍按原路径累计',async t=>{
  const form=handler=>'<title>Form</title>'+checkbox(handler).replace('type=','aria-label="Option" type=')
  const app=await fixture(t,form(''))
  assert.equal((await app.run('explore',opts)).status,'PASS')
  app.replace('<title>Form</title><main>Empty</main>')
  const missing=await app.run('replay',opts)
  assert.equal(missing.issues[0].step,1)
  assert.equal(missing.history.open,1)
  app.replace(form(broken))
  const observed=await app.run('explore',{...opts,accessibility:true})
  assert.equal(observed.counts.FAIL,3)
  assert.ok(observed.issues.every(r=>r.step===2))
  assert.equal(observed.history.open,1,JSON.stringify(observed.issues))
  assert.equal(observed.changes.new,0)
  assert.equal(observed.changes.ongoing,1)
  assert.equal(observed.changes.duplicate,2)
  const [record]=(await app.run('history')).history
  assert.equal(record.caseId,missing.issues[0].id)
  assert.equal(record.failures,2)
  assert.equal(record.failedStep,2)
})

test('前一步失败不能重开尚未执行到的第二次切换缺陷',async t=>{
  const app=await fixture(t,checkbox('if(!this.checked)event.preventDefault()'))
  writeFileSync(join(app.root,'qa-patterns.json'),JSON.stringify({version:1,checks:['repeated-toggle']}))
  const later=await app.run('explore',opts)
  assert.equal(later.history.open,1)
  assert.equal(later.issues[0].step,4)
  app.replace(checkbox())
  assert.equal((await app.run('retest',opts)).changes.fixed,1)
  app.replace(checkbox(broken))
  const earlier=await app.run('explore',opts)
  assert.equal(earlier.changes.reopened,0)
  assert.equal(earlier.changes.new,1)
  assert.equal(earlier.changes.duplicate,1)
  assert.deepEqual(earlier.history,{open:1,fixed:1})
  const records=(await app.run('history')).history
  assert.equal(records.find(r=>r.failedStep===4).state,'fixed')
  assert.equal(records.find(r=>r.failedStep===2).state,'open')
})
