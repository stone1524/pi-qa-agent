import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { recordResult } from '../auto/history.mjs'
import { artifact, fixture } from './web-fixture.mjs'

test('初探失败即使同轮复跑成功也保留失败步骤，后续重放可以独立恢复', async t => {
  const app=await fixture(t,requests=>requests.includes('/attempted')?
    '<input type="checkbox" data-testid="flag">':
    '<input type="checkbox" data-testid="flag" onclick="event.preventDefault();fetch(\'/attempted\')">')
  const result=await app.run('explore',{waitMs:180})
  assert.equal(result.status,'FAIL')
  assert.equal(result.issues[0].reason,'failed-during-discovery')
  assert.equal(result.issues[0].step,2)
  const row=artifact(result).rows.find(r=>r.status==='FAIL')
  assert.equal(row.probeReason,'failed-toggle')
  assert.equal(row.replayStatus,'PASS')
  assert.equal(result.changes.inconsistent,1)
  assert.equal(result.issues[0].inconsistent,true)
  assert.equal(result.issues[0].diagnostic,'state-mismatch')
  assert.equal(row.probeTimeline[1].status,'FAIL')
  assert.equal(row.timeline[1].status,'PASS')
  assert.deepEqual(row.probeTimeline[1].state,{expected:true,actual:false})
  assert.equal((await app.run('replay')).history.fixed,1)
})

test('只比较同一设备上确实执行过的步骤，新增的页面断言失败不算同轮不一致', async t => {
  const app=await fixture(t,requests=>{
    const effect=requests.filter(r=>r==='/').length>=3?'event.preventDefault()':''
    return '<input data-testid="flag" type="checkbox" onclick="'+effect+'">'
  })
  const mismatch=await app.run('explore',{waitMs:130})
  assert.equal(mismatch.status,'FAIL')
  assert.equal(mismatch.changes.inconsistent,1)
  assert.equal(mismatch.issues[0].inconsistent,true)
  app.replace('<input type="checkbox" data-testid="flag" onclick="console.error(\'PRIVATE_ERROR\')">')
  const later=await app.run('explore',{waitMs:130})
  assert.equal(later.status,'FAIL')
  assert.equal(later.issues[0].reason,'failed-errors')
  assert.equal(later.changes.inconsistent,0)
  assert.doesNotMatch(JSON.stringify(artifact(later)),/PRIVATE_ERROR/)
})

test('复验以当次执行为准，修复后可关闭初探失败的缺陷', async t => {
  const broken = '<input type="checkbox" data-testid="flag" onclick="event.preventDefault()">'
  const app = await fixture(t, broken)
  const first = await app.run('explore')
  assert.equal(first.status, 'FAIL')
  assert.equal(first.history.open, 1)
  const before = artifact(first, 'suite.json')
  app.replace('<input type="checkbox" data-testid="flag">')
  const fixed = await app.run('replay')
  assert.equal(fixed.status, 'PASS', JSON.stringify(fixed))
  assert.deepEqual(fixed.history, {open:0, fixed:1})
  assert.equal(artifact(fixed).rows.some(r => r.probeStatus), false)
  assert.deepEqual(artifact(first, 'suite.json'), before)
  app.replace(broken)
  assert.equal((await app.run('replay')).status, 'FAIL')
  assert.equal((await app.run('history')).history[0].reopens, 1)
})

test('只有初探时改过定位器也要说明，缺少独立结果的旧操作不能在重放中转绿', async t => {
  const app=await fixture(t,reqs=>{
    const id=reqs.filter(r=>r==='/').length===2?'drift':'original'
    return '<button data-testid="'+id+'">About</button>'
  })
  const result=await app.run('explore',{waitMs:100})
  assert.equal(result.status,'REVIEW',JSON.stringify(result))
  const row=artifact(result).rows.find(r=>r.kind==='activate')
  assert.equal(row.probeStatus,'REVIEW')
  assert.equal(row.probeStep,1)
  assert.equal(row.probeRepairs,1)
  assert.equal(result.history.open,0)
  const replay=await app.run('replay')
  assert.equal(replay.status,'REVIEW')
  assert.equal(replay.issues[0].reason,'no-observable-result')
})

test('同一测试 ID 被新控件复用时不点击替身，也不把旧缺陷标为已修复', async t => {
  const flag = (label, action) =>
    '<input type="checkbox" data-testid="flag" aria-label="'+label+'" onclick="'+action+'">'
  const app = await fixture(t, flag('Original', 'event.preventDefault()'))
  const first = await app.run('explore')
  assert.equal(first.status, 'FAIL')
  app.replace(flag('Other', "fetch('/other')"))
  const changed = await app.run('regress')
  assert.equal(changed.status, 'FAIL', JSON.stringify(changed))
  assert.equal(changed.history.open, 1)
  assert.ok(!app.requests.includes('/other'))
  assert.doesNotMatch(JSON.stringify(artifact(changed, 'suite.json')), /Original|Other/)
  const next = await app.run('explore')
  assert.equal(next.history.open, 1,JSON.stringify(next))
  assert.ok(artifact(next).rows.some(r => r.kind === 'regression' && r.status === 'FAIL'))
  app.replace(flag('Original', ''))
  const fixed = await app.run('regress')
  assert.equal(fixed.status, 'PASS', JSON.stringify(fixed))
  assert.equal(fixed.history.fixed, 1)
})

test('兼容旧缺陷库，缺少身份信息的 ID 操作只提示复核，通用断言照常复验', async t => {
  const app=await fixture(t, '<input data-testid="flag" type="checkbox" onclick="fetch(\'/clicked\')">')
  const {targetId}=await app.run('history')
  const dir=join(app.root,'.qa-auto',targetId)
  const legacy={targetId,profile:'novice.primary',status:'FAIL'}
  recordResult(dir,{...legacy,caseId:'old-checkbox',steps:[
    {action:'click',id:'flag'},{action:'toggle',id:'flag',checked:true},{action:'layout'}
  ]})
  recordResult(dir,{...legacy,caseId:'old-layout',steps:[{action:'layout'}]})
  const r=await app.run('regress')
  assert.equal(r.status,'REVIEW',JSON.stringify(r))
  assert.equal(r.issues[0].reason,'identity-unverified')
  assert.ok(!app.requests.includes('/clicked'))
  assert.deepEqual(r.history,{open:1,fixed:1})
  assert.equal(r.planned,2)
  assert.equal(r.executed,1)
  assert.match(readFileSync(r.file,'utf8'),/缺少控件身份记录/)
})

test('并发重放中取消任务时保留证据、停止后续任务，不制造缺陷', async t => {
  const controller=new AbortController()
  const html=Array.from({length:5},(_,i)=>'<input type="checkbox" data-testid="flag'+i+'">').join('')
  const app=await fixture(t,html)
  const first=await app.run('explore',{replayConcurrency:2})
  assert.equal(first.status,'PASS')
  app.replace(()=>{controller.abort();return html})
  const cancelled=await app.run('replay',{replayConcurrency:2},controller.signal)
  assert.equal(cancelled.status,'BLOCKED')
  assert.equal(cancelled.reason,'aborted')
  assert.equal(cancelled.planned,6)
  assert.ok(app.requests.length>0 && app.requests.length<=2)
  assert.ok(cancelled.checks<cancelled.planned)
  assert.equal(cancelled.counts.FAIL,0)
  assert.equal((await app.run('history')).history.length,0)
  assert.match(readFileSync(cancelled.file,'utf8'),/执行已取消/)
  app.replace(html)
  await assert.rejects(app.run('scan',{},controller.signal), {name:'AbortError'})
  assert.equal(app.requests.length,0)
})
