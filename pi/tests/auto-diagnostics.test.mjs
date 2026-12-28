import { test } from 'node:test'
import assert from 'node:assert/strict'
import { artifact, fixture } from './web-fixture.mjs'

test('失败时间线区分状态未改变和定位问题，只记录执行过的步骤与观察次数', async t => {
  const flag = '<input type="checkbox" data-testid="flag" aria-label="PRIVATE_LABEL">'
  const app = await fixture(t, flag)
  const good = await app.run('explore', {waitMs:180})
  assert.equal(good.status, 'PASS')
  app.replace(flag.replace('>', ' onclick="event.preventDefault();fetch(\'/once\')">'))
  const failed = await app.run('replay', {waitMs:180})
  assert.equal(failed.status, 'FAIL')
  assert.equal(failed.issues[0].reason, 'failed-toggle')
  assert.equal(failed.issues[0].diagnostic, 'state-mismatch')
  const row = artifact(failed).rows.find(r=>r.status==='FAIL')
  assert.deepEqual(row.timeline.map(s=>[s.action,s.status]), [['click','PASS'],['toggle','FAIL']])
  assert.ok(row.timeline.every(s=>Number.isInteger(s.durationMs) && s.durationMs>=0))
  assert.ok(row.timeline[1].reads>=2)
  assert.equal(row.timeline[1].diagnostic, 'state-mismatch')
  assert.equal(app.requests.filter(r=>r==='/once').length, 1)
  assert.doesNotMatch(JSON.stringify([row,failed]),/PRIVATE_LABEL/)
  for (const [html, code] of [
    ['<main>Empty</main>','missing'],
    [flag+flag,'ambiguous'],
    [flag.replace('PRIVATE_LABEL','Other'),'identity-changed'],
    [flag.replace('>', ' disabled>'),'unavailable']
  ]) {
    app.replace(html)
    const result = await app.run('replay',{waitMs:100})
    assert.equal(result.issues[0].diagnostic, code)
    assert.equal(result.issues[0].step, 1)
    assert.equal(artifact(result).rows[1].timeline.length, 1)
  }
})

test('跨设备按症状定位问题，分别记录首次、持续、修复和重开，不合并无关控件', async t => {
  const check = (id,broken)=>'<input type="checkbox" data-testid="'+id+'" '+(broken?'onclick="event.preventDefault()"':'')+'>'
  const page = (a,b)=>check('flag-a',a)+check('flag-b',b)
  const app = await fixture(t, page(true,true))
  const first = await app.run('matrix',{waitMs:120, replayConcurrency:3})
  assert.equal(first.counts.FAIL,8)
  assert.equal(first.changes.new,8)
  assert.equal(first.changes.inconsistent,0)
  assert.equal(first.failureGroups.length,2)
  assert.deepEqual(first.failureGroups.map(g=>g.count),[4,4])
  assert.equal(first.failureGroups[0].devices,3)
  assert.equal(first.failureGroups[0].diagnostic,'state-mismatch')
  const {rows}=artifact(first)
  assert.equal(new Set(rows.filter(r=>r.status==='FAIL').map(r=>r.group)).size,2)
  assert.ok(rows.filter(r=>r.status==='FAIL').every(r=>r.change==='new'))
  assert.doesNotMatch(JSON.stringify(first.failureGroups),/flag-/)
  app.replace(page(false,true))
  const second = await app.run('regress',{waitMs:120, replayConcurrency:3})
  assert.equal(second.changes.fixed,4)
  assert.equal(second.changes.ongoing,4)
  assert.equal(second.changes.new,0)
  assert.equal(second.failureGroups.length,1)
  assert.equal(second.failureGroups[0].id,first.failureGroups[1].id)
  app.replace(page(true,false))
  const third = await app.run('regress',{waitMs:120})
  assert.equal(third.changes.reopened,4)
  assert.equal(third.changes.fixed,4)
  assert.equal(third.failureGroups[0].id,first.failureGroups[0].id)
})

test('仅复验未解决缺陷，保留原模式和设备，空集不发起访问也不返回通过', async t => {
  const page = (a,b)=>['a','b'].map((name,i)=>
    '<input data-testid="'+name+'" type="checkbox" onclick="fetch(\'/'+name+'\');'+
    ([a,b][i]?"if (event.pointerType==='touch') event.preventDefault()":'')+'">').join('')
  const app = await fixture(t,page(true,true))
  const first = await app.run('matrix',{waitMs:120})
  assert.equal(first.history.open,4)
  app.replace(page(true,false))
  const two = await app.run('retest',{waitMs:120})
  assert.deepEqual(two.history,{open:2,fixed:2})
  app.replace(page(false,false))
  const fixed = await app.run('retest',{waitMs:120})
  assert.equal(fixed.status,'PASS')
  assert.equal(fixed.planned,2)
  assert.equal(fixed.changes.fixed,2)
  assert.deepEqual(artifact(fixed).rows.map(r=>r.device).sort(),['phone','tablet'])
  assert.ok(artifact(fixed).rows.every(r=>r.profile==='mobile'))
  assert.equal(app.requests.filter(r=>r==='/a').length,2)
  assert.ok(!app.requests.includes('/b'))
  app.replace(page(false,false))
  const empty = await app.run('retest')
  assert.equal(empty.status,'BLOCKED')
  assert.equal(empty.planned,0)
  assert.match(empty.reason,/未解决/)
  assert.equal(app.requests.length,0)
  const all = await app.run('regress')
  assert.equal(all.planned,4)
  assert.equal(all.changes.fixed,0)
  assert.ok(app.requests.includes('/b'))
})

test('全量历史回归先执行未解决的记录，先前已修复的检查仍全部执行',async t=>{
  const html=(a,b)=>['a','b'].map((name,i)=>'<input data-testid="'+name+'" type="checkbox" onclick="fetch(\'/'+name+'\');'+([a,b][i]?'event.preventDefault()':'')+'">').join('')
  const app=await fixture(t,html(true,true))
  const first=await app.run('explore',{waitMs:140})
  assert.equal(first.history.open,2)
  app.replace(html(true,false))
  const replay=await app.run('replay',{waitMs:140})
  assert.deepEqual(replay.history,{open:1,fixed:1})
  app.replace(html(true,false))
  const all=await app.run('regress',{waitMs:140})
  assert.deepEqual(app.requests.filter(r=>r!=='/'),['/a','/b'])
  assert.deepEqual(artifact(all).rows.map(r=>r.status),['FAIL','PASS'])
  assert.equal(all.checks,2)
  assert.equal(all.priorityCount,1)
})
