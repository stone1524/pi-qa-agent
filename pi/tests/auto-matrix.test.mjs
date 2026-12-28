import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { artifact, fixture } from './web-fixture.mjs'

test('移动模式矩阵在触屏设备使用触摸，在普通桌面使用鼠标并补键盘', async t => {
  const app = await fixture(t, `<meta name="viewport" content="width=device-width,initial-scale=1">
    <input type="checkbox" data-testid="mobile" onclick="fetch('/' + (event.pointerType || 'keyboard'))">`)
  const result = await app.run('matrix', {profile:'mobile', waitMs:200})
  assert.equal(result.status, 'PASS', JSON.stringify(result))
  const activated = artifact(result).rows.filter(r => r.kind === 'activate')
  assert.deepEqual(activated.map(r => [r.device,r.profile]), [
    ['desktop','novice'],['desktop','keyboard'],['phone','mobile'],['tablet','mobile']
  ])
  assert.equal(app.requests.filter(x => x === '/touch').length, 3)
  assert.equal(app.requests.filter(x => x === '/mouse').length, 1)
  assert.equal(app.requests.filter(x => x === '/keyboard').length, 1)
})

test('键盘矩阵在触屏设备实际触摸，移动模式的历史补测使用桌面可用的手势', async t => {
  const app = await fixture(t, `<input type="checkbox" data-testid="flag" onclick="fetch('/'+(event.pointerType||'key'))">`)
  const keys = await app.run('matrix',{profile:'keyboard',waitMs:100})
  assert.equal(keys.status,'PASS')
  assert.equal(app.requests.filter(x=>x==='/touch').length,2)
  assert.equal(app.requests.filter(x=>x==='/key').length,2)
  const mobile=artifact(keys,'suite.json').cases.filter(c=>c.profile==='mobile')
  assert.ok(!mobile.some(c=>c.steps.some(s=>s.action==='press')))
  writeFileSync(join(app.root,'qa-patterns.json'),JSON.stringify({version:1,checks:['repeated-toggle']}))
  const touch=await app.run('matrix',{profile:'mobile',waitMs:100})
  assert.equal(touch.status,'PASS',JSON.stringify(touch))
  const item=artifact(touch).rows.find(r=>r.id==='prior-repeated-toggle')
  assert.equal(item.device,'desktop')
  assert.equal(item.profile,'novice')
})

test('矩阵只将初探失败计入同一设备和模式，其他设备独立判定', async t => {
  const app = await fixture(t, `<input type="checkbox" data-testid="star"
    onclick="if(event.pointerType==='mouse')event.preventDefault()">`)
  const result = await app.run('matrix', {waitMs:100})
  assert.equal(result.status, 'FAIL')
  assert.equal(result.counts.FAIL, 1, JSON.stringify(result))
  assert.equal(result.history.open, 1)
  const rows = artifact(result).rows.filter(r => r.kind === 'activate')
  assert.deepEqual(rows.map(r => [r.device,r.profile,r.status,r.probeStatus]), [
    ['desktop','novice','FAIL','FAIL'],['desktop','keyboard','PASS',undefined],
    ['phone','mobile','PASS',undefined],['tablet','mobile','PASS',undefined]
  ])
})

test('显式并发只作用于独立网页重放，限制并发数、隔离本地存储、保持输出顺序', async t => {
  const app = await fixture(t, `<input data-testid="a" type="checkbox">
    <input data-testid="b" type="checkbox"><input data-testid="c" type="checkbox">
    <script>if(localStorage.used)console.error("shared");localStorage.used='true'</script>`, {delayMs:180})
  const first = await app.run('explore')
  assert.equal(first.status, 'PASS')
  assert.equal(app.peak, 1)
  const next = await app.run('replay', {replayConcurrency:2})
  assert.equal(next.status, 'PASS', JSON.stringify(next))
  assert.equal(app.peak, 2)
  const order = r => artifact(r).rows.map(row => [row.id,row.status,row.profile,row.device])
  assert.deepEqual(order(first), order(next))
  assert.equal(next.checks, 4)
  assert.equal(next.replayConcurrency, 2)
  for (const replayConcurrency of [0,2.5,5,'2'])
    await assert.rejects(app.run('replay', {replayConcurrency}), /参数/)
})

test('同名视口尺寸变化不能关闭原缺陷，恢复原设备后仍能精确复验',async t=>{
  const app=await fixture(t,`<meta name="viewport" content="width=device-width,initial-scale=1">
    <input type="checkbox" data-testid="flag" onclick="if(innerWidth<360)event.preventDefault()">`)
  const dir=join(app.root,'qa-targets')
  mkdirSync(dir)
  const size=width=>writeFileSync(join(dir,'project.json'),JSON.stringify({
    target:{kind:'web',url:app.ref},devices:[{name:'phone',width,height:800,touch:true}]
  }))
  const run=action=>app.run(action,{ref:'project',waitMs:140})
  size(320)
  const first=await run('matrix')
  assert.equal(first.history.open,1)
  size(390)
  const before=app.requests.length
  const changed=await run('retest')
  assert.equal(changed.status,'BLOCKED')
  assert.equal(changed.executed,0)
  assert.equal(changed.issues[0].reason,'viewport-changed')
  assert.equal(changed.history.open,1)
  assert.equal(app.requests.length,before)
  const other=await run('matrix')
  assert.equal(other.history.open,1,JSON.stringify(other))
  assert.equal(other.counts.BLOCKED,1)
  assert.equal(other.changes.fixed,0)
  size(320)
  app.replace('<input type="checkbox" data-testid="flag">')
  const fixed=await run('retest')
  assert.equal(fixed.status,'PASS')
  assert.equal(fixed.changes.fixed,1)
  assert.equal(fixed.history.open,0)
})
