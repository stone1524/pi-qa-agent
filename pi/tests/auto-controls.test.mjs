import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initialSnapshot } from '../auto/explore.mjs'
import { artifact, fixture } from './web-fixture.mjs'

test('首屏观察按单次扫描的预算停止，已有的控件可立即使用',async t=>{
  // 页面计时从文档加载开始，扫描计时从第一次观察开始。用可控的观察耗时覆盖预算边界。
  let elapsed=0
  t.mock.method(performance,'now',()=>elapsed)
  const scan=async (waitMs,readyAt)=>{
    elapsed=0
    const event={reads:0}
    const page={evaluate:async()=>{
      elapsed+=100
      const raw=elapsed>=readyAt?[{id:'late',role:'checkbox',name:'Ready',checked:false}]:[]
      return {raw,busy:false,truncated:false}
    }}
    const state=await initialSnapshot(page,{waitMs,event})
    return [state.rows.length,event.reads]
  }
  assert.deepEqual(await scan(100,280),[0,1])
  assert.deepEqual(await scan(1200,280),[1,3])
  assert.deepEqual(await scan(100,0),[1,1])
})

test('扫描、规划和复验能等到首屏异步表单，超时上限可控', async t => {
  const app = await fixture(t, '<main>Loading</main>')
  const short = await app.run('scan', {waitMs:100})
  assert.equal(short.status, 'REVIEW')
  assert.equal(short.candidates.length,0)
  app.replace(`<body><script>
    setTimeout(()=>document.body.innerHTML='<label><input type="checkbox" data-testid="late">Ready</label>',280)
    </script></body>`)
  const scan = await app.run('scan', {waitMs:1200})
  assert.equal(scan.status, 'PASS')
  assert.equal(scan.candidates.length, 1)
  const first = await app.run('explore')
  assert.equal(first.status, 'PASS', JSON.stringify(first))
  assert.equal(first.generated, 2)
  assert.equal((await app.run('replay')).status, 'PASS')
  for (const waitMs of [0, 5.1, 12000, 'fast'])
    await assert.rejects(app.run('scan', {waitMs}), /参数/)
})

test('异步出现的二级按钮会被探索和独立复验，每条路径每步只激活一次', async t => {
  const page = ms => `<button data-testid="more" onclick="fetch('/more');setTimeout(()=>document.getElementById('child').hidden=false,${ms})">More</button>
    <button id="child" hidden data-testid="tips" aria-expanded="false"
      onclick="fetch('/tips');setTimeout(()=>this.setAttribute('aria-expanded','true'),210)">Help</button>`
  const app = await fixture(t, page(235))
  const first = await app.run('explore')
  assert.equal(first.status, 'PASS', JSON.stringify(first))
  const suite = artifact(first, 'suite.json')
  assert.ok(suite.cases.some(c => c.steps.some(s => s.action === 'click' && s.id === 'tips')))
  assert.equal(first.generated, 3)
  app.replace(page(425))
  const again = await app.run('replay')
  assert.equal(again.status, 'PASS', JSON.stringify(again))
  assert.equal(app.requests.filter(x => x === '/more').length, 2)
  assert.equal(app.requests.filter(x => x === '/tips').length, 1)
  app.replace('<button data-testid="more" onclick="fetch(\'/more\')">More</button>')
  const missing = await app.run('replay')
  assert.equal(missing.status, 'FAIL')
  assert.ok(missing.issues.some(i => i.reason === 'failed-expect'))
  assert.equal(app.requests.filter(x => x === '/more').length, 2)
  assert.ok(!app.requests.includes('/tips'))
})

test('即时进度提示不会遮蔽稍后出现的可交互控件', async t => {
  const app=await fixture(t,`<button data-testid="load" onclick="
    document.querySelector('output').textContent='Working';
    setTimeout(()=>document.getElementById('late').hidden=false,225)">More</button>
    <output>Ready</output>
    <input type="checkbox" id="late" data-testid="child" hidden>`)
  const result=await app.run('explore')
  assert.equal(result.status,'PASS',JSON.stringify(result))
  assert.equal(result.generated,3)
  const suite=artifact(result,'suite.json')
  assert.ok(suite.cases.some(c=>c.steps.some(s=>s.id==='child' && s.action==='click')))
  app.replace('<button data-testid="load" onclick="document.querySelector(\'output\').textContent=\'Working\'">More</button><output>Ready</output>')
  const failed=await app.run('replay',{waitMs:150})
  assert.equal(failed.status,'FAIL')
  assert.ok(failed.issues.some(i=>i.reason==='failed-expect'))
})

test('已有默认值的必填项先清空再验证，短输入遵守长度限制，跳过只读字段', async t => {
  const app=await fixture(t,`<form>
    <input data-testid="title" value="LOCAL_ORIGINAL" required maxlength="3">
    <input data-testid="fixed" value="LOCAL_READONLY" readonly>
    <button data-testid="save" onclick="event.preventDefault();document.querySelector('output').hidden=false">Save</button>
    <output hidden data-testid="notice">Saved</output>
    </form>`)
  const scan=await app.run('scan')
  assert.equal(scan.candidates.length,2)
  const result=await app.run('matrix',{waitMs:200})
  assert.equal(result.status,'PASS', JSON.stringify(result))
  assert.equal(result.generated,4)
  const suite=artifact(result,'suite.json')
  assert.doesNotMatch(JSON.stringify(suite),/LOCAL_|fixed/)
  const required=suite.cases.find(c=>c.kind==='required')
  assert.deepEqual(required.steps.slice(0,2).map(s=>s.action),['empty','nativeValid'])
  assert.ok(suite.cases.filter(c=>c.kind==='input').every(c=>c.steps[0].value.length<=3))
  app.replace('<input data-testid="title" value="LOCAL_ORIGINAL" maxlength="3">')
  const removed=await app.run('replay',{waitMs:100})
  assert.equal(removed.status,'FAIL')
  assert.ok(removed.issues.some(i=>i.id===required.id))
})

test('单选下拉框用稳定选项复验，不保留选项原文，选项消失时不改选其他项', async t => {
  const page = options => `<label>Color<select data-testid="color" onchange="fetch('/changed-'+this.value)">
    <option value="">Pick</option><option value="disabled" disabled>Off</option>
    <option value="delete">Delete</option>${options}</select></label>
    <select multiple data-testid="many"><option>Other</option></select>`
  const blue='<option value="blue">OriginalChoice</option>', red='<option value="red">Replacement</option>'
  const app = await fixture(t, page(blue+red))
  const result = await app.run('explore', {waitMs:200})
  assert.equal(result.status,'PASS',JSON.stringify(result))
  assert.equal(result.generated,2)
  assert.ok(app.requests.includes('/changed-blue'))
  const suite = artifact(result,'suite.json')
  assert.deepEqual(suite.cases[1].steps.map(s=>s.action), ['choose','checkChoice','layout','errors'])
  assert.doesNotMatch(JSON.stringify(suite),/OriginalChoice|Replacement|blue|red|Delete|Pick/)
  app.replace(page(red+blue))
  assert.equal((await app.run('replay')).status,'PASS')
  assert.deepEqual(app.requests.filter(s=>s.startsWith('/changed-')), ['/changed-blue'])
  app.replace(page(red))
  const missing=await app.run('replay',{waitMs:200})
  assert.equal(missing.status,'FAIL')
  assert.equal(missing.history.open,1)
  assert.ok(!app.requests.some(s=>s.startsWith('/changed-')))
  app.replace(page(blue))
  assert.equal((await app.run('regress')).history.fixed,1)
})

test('能核对单选框、开关、选项卡和按压按钮的实际状态，失效后逐项报错', async t => {
  const controls = works => `<input type="radio" data-testid="radio" name="sample" ${works?'':'onclick="event.preventDefault()"'}>
    <button role="switch" aria-checked="false" data-testid="switch"
      onclick="${works?"this.setAttribute('aria-checked','true')":''}">Mode</button>
    <button role="tab" aria-selected="false" data-testid="tab"
      onclick="${works?"this.setAttribute('aria-selected','true')":''}">Today</button>
    <button aria-pressed="false" data-testid="pin"
      onclick="${works?"this.setAttribute('aria-pressed','true')":''}">Toggle pin</button>`
  const app = await fixture(t, controls(true))
  const result = await app.run('explore', {waitMs:150})
  assert.equal(result.status, 'PASS', JSON.stringify(result))
  assert.equal(result.generated, 5)
  const actions = artifact(result,'suite.json').cases.slice(1).map(c=>c.steps[1].action)
  assert.deepEqual(actions, ['toggle','toggle','selected','pressed'])
  app.replace(controls(false))
  const broken = await app.run('replay', {waitMs:150})
  assert.equal(broken.counts.FAIL, 4)
  assert.ok(broken.issues.every(i => i.step===2))
  assert.equal(broken.history.open, 4)
  app.replace(controls(true))
  const fixed = await app.run('regress', {waitMs:150})
  assert.equal(fixed.status, 'PASS')
  assert.equal(fixed.history.fixed, 4)
})

test('名称采用同一 DOM 树内的 aria-labelledby，多个标签按引用顺序处理，私有节点不参与扫描', async t => {
  const app = await fixture(t,`<div id="verb">Help</div><div id="noun">topics</div>
    <button aria-labelledby="verb noun" aria-label="Details" aria-pressed="false"
      onclick="fetch('/light');this.setAttribute('aria-pressed','true')">More</button>
    <div id="host"></div>
    <span data-qa-private id="hiddenName">Help PRIVATE_TEXT</span>
    <button aria-labelledby="hiddenName" data-testid="privateRef" onclick="fetch('/private')">Help</button>
    <section data-qa-private><div id="hiddenHost"></div></section>
    <script>
      const nested='<span id="verb">Show info</span><button aria-labelledby="verb" aria-label="Open" aria-expanded="false">More</button>'
      const root=document.querySelector('#host').attachShadow({mode:'open'})
      root.innerHTML=nested
      root.querySelector('button').onclick=e=>{fetch('/nested');e.target.setAttribute('aria-expanded','true')}
      document.querySelector('#hiddenHost').attachShadow({mode:'open'}).innerHTML='<input data-testid="privateShadow">'
    </script>`)
  const scan = await app.run('scan',{waitMs:150})
  assert.equal(scan.available,2)
  const result = await app.run('explore',{waitMs:150})
  assert.equal(result.status,'PASS',JSON.stringify(result))
  const suite = artifact(result,'suite.json')
  assert.deepEqual(suite.cases.slice(1).map(c=>c.steps[0].name),['Help topics','Show info'])
  assert.doesNotMatch(JSON.stringify([scan,suite,result]),/PRIVATE_|privateRef|privateShadow/)
  assert.ok(app.requests.includes('/light') && app.requests.includes('/nested'))
  assert.ok(!app.requests.includes('/private'))
  app.replace('<button aria-label="Help topics" onclick="fetch(\'/wrong\')">More</button>'.repeat(2))
  const conflict=await app.run('replay',{waitMs:100})
  assert.equal(conflict.status,'FAIL')
  assert.equal(conflict.issues[0].diagnostic,'ambiguous')
  assert.ok(!app.requests.includes('/wrong'))
})

test('存在可用控件时仍等待 aria-busy 结束，忽略暂时出现的控件，不把未完成的页面判为稳定', async t=>{
  const page=ms=>`<input type="checkbox" data-testid="ready">
    <main aria-busy="true" id="zone">
      <input type="checkbox" data-testid="loading" onclick="fetch('/transient')">
    </main><script>setTimeout(()=>{
      const zone=document.querySelector('#zone')
      zone.innerHTML='<input type="checkbox" data-testid="late" onclick="fetch(\\'/late\\')">'
      zone.setAttribute('aria-busy','false')
    },${ms})</script>`
  const app=await fixture(t,page(260))
  const scan=await app.run('scan',{waitMs:1200})
  assert.equal(scan.status,'PASS')
  assert.equal(scan.available,2)
  const result=await app.run('explore',{waitMs:1200})
  assert.equal(result.status,'PASS',JSON.stringify(result))
  const ids=artifact(result,'suite.json').cases.flatMap(c=>c.steps.filter(s=>s.action==='click').map(s=>s.id))
  assert.deepEqual(ids,['ready','late'])
  assert.ok(!app.requests.includes('/transient'))
  assert.ok(app.requests.includes('/late'))
  app.replace(page(60000))
  const pending=await app.run('scan',{waitMs:140})
  assert.equal(pending.status,'REVIEW')
  assert.equal(pending.capped,true)
  assert.equal(pending.available,1)
  const stale=await app.run('explore',{waitMs:140})
  assert.equal(stale.status,'REVIEW')
  assert.equal(stale.capped,true)
  assert.ok(stale.coverage.busy)
  assert.ok(!app.requests.includes('/transient'))
})

test('被引用图片的替代文字决定控件身份，名称变化后不操作也不关闭旧缺陷',async t=>{
  const page=(alt,broken)=>`<img id="icon" alt="${alt}">
    <button data-testid="image-action" aria-label="More" aria-labelledby="icon" aria-pressed="false"
      onclick="fetch('/activated');${broken?'':"this.setAttribute('aria-pressed','true')"}">More</button>`
  const app=await fixture(t,page('Help',true))
  const first=await app.run('explore',{waitMs:120})
  assert.equal(first.status,'FAIL')
  assert.equal(artifact(first,'suite.json').cases[1].hints[0].name,'Help')
  app.replace(page('Details',false))
  const other=await app.run('retest')
  assert.equal(other.status,'FAIL')
  assert.equal(other.issues[0].diagnostic,'identity-changed')
  assert.equal(other.history.open,1)
  assert.ok(!app.requests.includes('/activated'))
  app.replace(page('Help',false))
  assert.equal((await app.run('retest')).changes.fixed,1)
})

test('布局时间线记录等待页面更新的次数，不受私密宿主内的忙碌提示影响', async t=>{
  const app=await fixture(t,'<main aria-busy="true"><button>Help</button></main>')
  const result=await app.run('explore',{waitMs:180})
  assert.equal(result.status,'REVIEW')
  const event=artifact(result).rows[0].timeline[0]
  assert.equal(event.diagnostic,'updating')
  assert.ok(event.reads>1)
  app.replace(`<div id="private" data-qa-private></div><input type="checkbox" data-testid="flag">
    <script>document.querySelector('#private').attachShadow({mode:'open'}).innerHTML='<span aria-busy="true">Working</span>'</script>`)
  const ready=await app.run('explore',{waitMs:130})
  assert.equal(ready.status,'PASS',JSON.stringify(ready))
  assert.equal(ready.capped,false)
})
