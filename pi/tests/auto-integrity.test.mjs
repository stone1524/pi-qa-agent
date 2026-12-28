import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {syncBuiltinESMExports} from 'node:module'
import {artifact,fixture} from './web-fixture.mjs'
import {recordResult,readHistory,historySnapshot,commitResult} from '../auto/history.mjs'
import {assessAttempts,separateProbe,triage} from '../auto/triage.mjs'

const opts={waitMs:160,replayConcurrency:4}
const check=(id,handler='')=>'<input data-testid="'+id+'" type="checkbox" onclick="'+handler+'">'
const broken='event.preventDefault()'
const cache=(app,targetId)=>join(app.root,'.qa-auto',targetId)
function suite(app,targetId,cases) {
  fs.writeFileSync(join(cache(app,targetId),'suite-novice.json'),JSON.stringify({targetId,profile:'novice',cases}))
}

test('同轮不同后缀对已知失败给出相反结论时，不关闭再新建，也不能将通过算成修复',async t=>{
  const app=await fixture(t,check('flag',broken))
  const initial=await app.run('explore',opts)
  const original=artifact(initial,'suite.json').cases.find(c=>c.kind==='activate')
  const variant={...original,id:'short',steps:original.steps.slice(0,2)}
  for (const passFirst of [true,false]) {
    // 控制页面内容的顺序。两种顺序下，同一条旧路径均通过，短路径失败。
    suite(app,initial.targetId,passFirst?[original,variant]:[variant,original])
    app.replace(requests=>check('flag',(requests.filter(r=>r==='/').length===1)===passFirst?'':broken))
    const result=await app.run('replay',{...opts,replayConcurrency:1})
    assert.equal(result.status,'FAIL')
    assert.equal(result.changes.fixed,0,JSON.stringify(result.issues))
    assert.equal(result.changes.new,0)
    assert.equal(result.changes.ongoing,1)
    assert.deepEqual(result.history,{open:1,fixed:0})
    assert.equal(result.counts.REVIEW,1)
    assert.equal(result.issues.find(r=>r.id===original.id).reason,'conflicting-evidence')
    assert.equal(result.issues.find(r=>r.id===variant.id).historyCaseId,original.id)
  }
  const [record]=(await app.run('history')).history
  assert.equal(record.failures,3)
  app.replace(check('flag'))
  assert.equal((await app.run('retest',opts)).changes.fixed,1)
})

test('单独回归在第 2 步提前失败时，不能重开第 4 步的已修复缺陷',async t=>{
  const app=await fixture(t,check('flag','if(!this.checked)event.preventDefault()'))
  fs.writeFileSync(join(app.root,'qa-patterns.json'),JSON.stringify({version:1,checks:['repeated-toggle']}))
  const first=await app.run('explore',opts)
  assert.equal(first.issues[0].step,4)
  app.replace(check('flag'))
  assert.equal((await app.run('retest',opts)).changes.fixed,1)
  app.replace(check('flag',broken))
  const before=await app.run('regress',opts)
  assert.equal(before.issues[0].step,2)
  assert.equal(before.changes.reopened,0)
  assert.equal(before.changes.new,1)
  assert.deepEqual(before.history,{open:1,fixed:1})
  const again=await app.run('regress',opts)
  assert.equal(again.changes.ongoing,1)
  assert.equal(again.checks,1) // 相同完整路径只执行一次，保留不同断言的各自历史。
  assert.equal(again.changes.duplicate,0)
  const records=readHistory(cache(app,first.targetId),first.targetId)
  assert.equal(records.find(r=>r.failedStep===4).failures,1)
  assert.equal(records.find(r=>r.failedStep===4).state,'fixed')
  assert.equal(records.find(r=>r.failedStep===2).failures,2)
  app.replace(check('flag'))
  const verified=await app.run('retest',opts)
  assert.equal(verified.changes.fixed,1)
  assert.deepEqual(verified.history,{open:0,fixed:2})
})

test('输入断言遇到不同的非公开错误值时，不能仅因同为状态不符就合并',async t=>{
  const app=await fixture(t,'<input data-testid="query">')
  const first=await app.run('explore',opts)
  const original=artifact(first,'suite.json').cases.find(c=>c.kind==='input')
  suite(app,first.targetId,[original,{...original,id:'short',steps:original.steps.slice(0,2)}])
  app.replace(requests=>'<input data-testid="query" oninput="this.value=\'PRIVATE_'+requests.filter(r=>r==='/').length+'\'">')
  const result=await app.run('replay',opts)
  assert.equal(result.counts.FAIL,2)
  assert.equal(result.changes.duplicate,0)
  assert.equal(result.recordedFailures,2)
  assert.equal(result.history.open,2)
  const records=readHistory(cache(app,first.targetId),first.targetId)
  assert.doesNotMatch(JSON.stringify([artifact(result),records,result]),/PRIVATE_/)
  assert.doesNotMatch(fs.readFileSync(result.junit,'utf8'),/PRIVATE_/)
})

test('来自旧套件的 ID 没有身份依据时，重放不能关闭缺陷或点击替代控件',async t=>{
  const app=await fixture(t,check('flag',"fetch('/unexpected')"))
  const {targetId}=await app.run('history')
  const steps=[{action:'click',id:'flag'},{action:'toggle',id:'flag',checked:true}]
  recordResult(cache(app,targetId),{targetId,steps,profile:'novice.primary',caseId:'old',status:'FAIL'})
  suite(app,targetId,[{id:'old',kind:'activate',steps}])
  const result=await app.run('replay',opts)
  assert.equal(result.status,'REVIEW')
  assert.equal(result.executed,0)
  assert.equal(result.changes.fixed,0)
  assert.equal(result.history.open,1)
  assert.equal(result.issues[0].reason,'identity-unverified')
  assert.ok(!app.requests.includes('/unexpected'))
})

test('单项缺陷文件写入出错时，后续已确认失败仍入库，报告逐条核对未保存证据',async t=>{
  const app=await fixture(t,check('one',broken)+check('two',broken))
  const rename=fs.renameSync
  let writes=0
  const mock=t.mock.method(fs,'renameSync',(temp,file)=>{
    if (/defects-[a-f0-9]+[\\/][a-f0-9]{64}\.json$/.test(file) && ++writes===1)
      throw Object.assign(Error('PRIVATE_DISK_MESSAGE'),{code:'EIO'})
    return rename(temp,file)
  })
  syncBuiltinESMExports()
  let result
  try {result=await app.run('explore',opts)}
  finally {mock.mock.restore();syncBuiltinESMExports()}
  assert.equal(result.status,'BLOCKED')
  assert.equal(result.counts.FAIL,2)
  assert.equal(writes,2)
  assert.equal(result.recordedFailures,1)
  assert.equal(result.changes.untracked,1)
  assert.equal(result.history.open,1)
  assert.equal(result.issues.filter(r=>r.reason==='failed-toggle').length,2)
  assert.equal(result.issues.filter(r=>r.persistenceError).length,1)
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_DISK/)
  assert.match(fs.readFileSync(result.file,'utf8'),/历史写入失败/)
  assert.match(fs.readFileSync(result.junit,'utf8'),/<error /)
  const retry=await app.run('replay',opts)
  assert.equal(retry.changes.new,1)
  assert.equal(retry.changes.ongoing,1)
  assert.equal(retry.history.open,2)
})

test('初探的控件断言和复跑的页面错误分别失败时，两份独立证据都能复验',async t=>{
  const app=await fixture(t,requests=>check('flag',requests.filter(r=>r==='/').length===2?broken:"console.error('PRIVATE_JS')"))
  const result=await app.run('explore',opts)
  assert.equal(result.status,'FAIL')
  assert.equal(result.recordedFailures,2,JSON.stringify(result.issues))
  assert.equal(result.history.open,2)
  assert.equal(result.changes.inconsistent,1)
  const records=readHistory(cache(app,result.targetId),result.targetId)
  assert.deepEqual(records.map(r=>r.failedStep).sort(),[2,4])
  assert.deepEqual(records.map(r=>r.reason).sort(),['failed-errors','failed-toggle'])
  assert.doesNotMatch(JSON.stringify(artifact(result)),/PRIVATE_JS/)
  app.replace(check('flag',"console.error('PRIVATE_JS')"))
  const again=await app.run('retest',opts)
  assert.deepEqual(again.history,{open:1,fixed:1})
  assert.equal(again.changes.fixed,1)
  assert.equal(again.changes.ongoing,1)
  app.replace(check('flag'))
  assert.equal((await app.run('retest',opts)).changes.fixed,1)
})

test('人工取消后不采用先前批次的通过结果关闭历史，已确认失败仍保留',async t=>{
  const fields=handler=>check('first',handler)+check('second',handler)
  const app=await fixture(t,fields(broken))
  const first=await app.run('explore',opts)
  assert.equal(first.history.open,2)
  for (const handler of ['',broken]) {
    const controller=new AbortController()
    app.replace(requests=>{
      if (requests.filter(r=>r==='/').length===2) controller.abort()
      return fields(handler)
    })
    const partial=await app.run('retest',{...opts,replayConcurrency:1},controller.signal)
    assert.equal(partial.status,'BLOCKED')
    assert.equal(partial.changes.fixed,0)
    assert.equal(partial.changes.ongoing,handler?1:0)
    if (!handler) assert.equal(artifact(partial).rows[0].reason,'incomplete-verification')
    const records=(await app.run('history')).history
    assert.equal(records.filter(r=>r.state==='open').length,2)
    assert.equal(records.reduce((n,r)=>n+r.failures,0),handler?3:2)
  }
})

test('发现阶段一直处于忙碌状态时，一次已加载的重放不能单独证明修复',async t=>{
  const app=await fixture(t,check('flag',broken))
  const first=await app.run('explore',opts)
  assert.equal(first.history.open,1)
  app.replace(requests=>requests.filter(r=>r==='/').length===1?
    '<main aria-busy="true">Pending</main>':check('flag'))
  const pending=await app.run('explore',opts)
  assert.equal(pending.status,'REVIEW')
  assert.ok(pending.coverage.busy)
  assert.equal(pending.changes.fixed,0)
  assert.equal(pending.history.open,1)
  app.replace(check('flag'))
  assert.equal((await app.run('retest',opts)).changes.fixed,1)
})

test('两个复验都从未解决开始，较快的通过不能抢在较慢的失败前记一次修复和重开',async t=>{
  const app=await fixture(t,check('flag',broken))
  const first=await app.run('explore',opts)
  assert.equal(first.history.open,1)
  app.replace(requests=>check('flag',requests.filter(r=>r==='/').length===1?'':broken))
  const together=()=>Promise.all([0,1].map(()=>app.run('retest',{...opts,waitMs:1100})))
  const runs=await together()
  assert.equal(runs.reduce((n,r)=>n+r.changes.fixed,0),0)
  assert.equal(runs.reduce((n,r)=>n+r.changes.reopened,0),0)
  assert.deepEqual(runs.map(r=>r.status).sort(),['FAIL','REVIEW'])
  assert.equal(runs.find(r=>r.status==='FAIL').changes.ongoing,1)
  const [old]=(await app.run('history')).history
  assert.equal(old.failures,2)
  assert.equal(old.reopens,0)
  app.replace(check('flag'))
  const verified=await together()
  assert.ok(verified.every(r=>r.status==='PASS'),JSON.stringify(verified))
  assert.equal(verified.reduce((n,r)=>n+r.changes.fixed,0),1)
  assert.equal((await app.run('history')).history[0].state,'fixed')
})

test('取消发生在下一个初探、首个复跑或并行复跑时，都保留已经确认的初探失败',async t=>{
  for (const stage of ['discovery','waiting','replaying']) {
    const controller=new AbortController()
    const app=await fixture(t,requests=>{
      if (requests.filter(r=>r==='/').length===3) controller.abort()
      return check('flag',broken)+(stage==='discovery'?check('next'):'')
    })
    const result=await app.run('explore',{...opts,replayConcurrency:stage==='replaying'?4:1},controller.signal)
    assert.equal(result.status,'BLOCKED',stage)
    assert.equal(result.recordedFailures,1,stage)
    assert.deepEqual(result.history,{open:1,fixed:0})
    assert.equal(result.counts.FAIL,1)
    assert.equal(result.changes.new,1)
    assert.equal(result.changes.fixed,0)
    const rows=artifact(result).rows.filter(r=>r.status==='FAIL')
    assert.equal(rows[0].probeTimeline.at(-1).status,'FAIL')
    assert.equal(rows[0].executed,true)
    assert.ok(result.executed>=1)
    const local=artifact(result,'suite.json')
    assert.ok(local.cases.some(c=>c.id===rows[0].id))
    if (stage==='discovery') {
      assert.equal(local.partial,true)
      assert.equal(fs.existsSync(join(cache(app,result.targetId),'suite-novice.json')),false)
    }
    assert.equal(rows[0].step,2)
    const records=(await app.run('history')).history
    assert.deepEqual(records.map(r=>[r.state,r.failures,r.reason]),[['open',1,'failed-toggle']])
    app.replace(check('flag'))
    const again=await app.run('retest',opts)
    assert.equal(again.changes.fixed,1)
  }
})

test('同路径已越过第一处失败后遇到另一断言，两处均由一次完整复验确认',async t=>{
  const app=await fixture(t,check('flag',broken))
  const first=await app.run('explore',opts)
  assert.equal(first.issues[0].step,2)
  app.replace(check('flag',"console.error('PRIVATE_ERROR')"))
  const other=await app.run('retest',opts)
  assert.equal(other.issues[0].step,4)
  assert.equal(other.changes.new,1)
  assert.equal(other.changes.fixed,0)
  assert.equal(other.history.open,2)
  const same=await app.run('retest',opts)
  assert.equal(same.changes.ongoing,1)
  assert.equal(same.checks,1)
  const open=(await app.run('history')).history
  assert.deepEqual(open.map(r=>[r.failedStep,r.failures]).sort(),[[2,1],[4,2]])
  app.replace(check('flag',"fetch('/actual-click')"))
  const fixed=await app.run('regress',opts)
  assert.equal(fixed.priorityCount,1)
  assert.equal(fixed.changes.fixed,2)
  assert.deepEqual(artifact(fixed).rows[0].fixedCaseIds.sort(),open.map(r=>r.caseId).sort())
  assert.equal(app.requests.filter(r=>r==='/actual-click').length,1)
  assert.equal(fixed.history.fixed,2)
  assert.match(fs.readFileSync(fixed.file,'utf8'),/已复验/)
})

test('下拉框可核对的同一错误选项只累计一次，不同错误选项分别保留',async t=>{
  const page=(value='')=>'<select data-testid="color" onchange="'+(value?'this.value=\''+value+'\'':'')+'">'+
    '<option value="red">FirstColor</option><option value="blue">SecondColor</option>'+
    '<option value="green">ThirdColor</option></select>'
  const app=await fixture(t,page())
  const first=await app.run('explore',opts)
  const original=artifact(first,'suite.json').cases.find(c=>c.kind==='choice')
  suite(app,first.targetId,[original,{...original,id:'short',steps:original.steps.slice(0,2)}])
  app.replace(page('red'))
  const same=await app.run('replay',opts)
  assert.equal(same.counts.FAIL,2)
  assert.equal(same.recordedFailures,1)
  assert.equal(same.changes.duplicate,1)
  app.replace(requests=>page(requests.filter(r=>r==='/').length===1?'red':'green'))
  const different=await app.run('replay',opts)
  assert.equal(different.changes.duplicate,0)
  assert.equal(different.history.open,2)
  assert.equal(different.recordedFailures,2)
  assert.doesNotMatch(JSON.stringify([artifact(same),artifact(different),different]),/FirstColor|ThirdColor|green/)
})

test('原路径已登记初探失败位置时，复跑在另一断言失败不能重复建立初探短路径',async t=>{
  const app=await fixture(t,check('flag',broken))
  const first=await app.run('explore',opts)
  assert.equal(first.issues[0].step,2)
  fs.writeFileSync(join(app.root,'.qa-auto','qa-patterns.json'),JSON.stringify({version:1,checks:[]}))
  app.replace(requests=>check('flag',requests.filter(r=>r==='/').length===2?broken:"console.error('PRIVATE_LOG')"))
  const second=await app.run('explore',opts)
  assert.equal(second.separateProbes,1)
  assert.equal(second.recordedFailures,2)
  assert.equal(second.changes.ongoing,1,JSON.stringify(second.issues))
  assert.equal(second.changes.new,1)
  assert.equal(second.history.open,2)
  const history=(await app.run('history')).history
  assert.deepEqual(history.map(r=>[r.failedStep,r.failures]).sort(),[[2,2],[4,1]])
  assert.equal(second.issues.find(r=>r.sourceCaseId).historyCaseId,first.issues[0].id)
  app.replace(check('flag'))
  const good=await app.run('retest',opts)
  assert.equal(good.changes.fixed,2)
  assert.equal(good.checks,1)
})

test('初探操作对象缺失与复跑其他对象不可用都留存，同源路径可以再次独立验证',async t=>{
  const app=await fixture(t,'')
  const {targetId}=await app.run('history')
  const dir=cache(app,targetId)
  const steps=[{action:'fill',id:'input',value:'QA'},{action:'click',id:'go'},{action:'layout'},{action:'errors'}]
  const screen={width:1240,height:740,touch:false,channel:'chrome'}
  const timeline=[{action:'fill',status:'PASS',durationMs:1},{action:'click',status:'FAIL',diagnostic:'unavailable',durationMs:2}]
  const probeTimeline=[{action:'fill',status:'FAIL',diagnostic:'missing',durationMs:2}]
  const verdict=assessAttempts({status:'FAIL',reason:'failed-click',step:2,diagnostic:'unavailable',timeline},
    {probeStatus:'FAIL',probeReason:'failed-fill',probeStep:1},probeTimeline)
  const row={...verdict,profile:'novice',device:'primary',id:'source',screen,timeline,steps}
  const entry={row,job:{steps,screen,p:row.profile,device:{name:'primary'}}}
  const extra=separateProbe(entry)
  assert.ok(extra)
  const completed=[entry,extra]
  const snapshot=historySnapshot([],completed)
  const report=triage(completed,(item,job,failureKey,reason)=>commitResult(dir,{
    targetId,profile:'novice.primary',steps:job.steps,screen,reason,caseId:item.id,step:item.step,status:item.status,failureKey
  },snapshot))
  assert.equal(report.recordedFailures,2)
  assert.equal(report.changes.untracked,0)
  const records=readHistory(dir,targetId)
  assert.deepEqual(records.map(r=>[r.failedStep,r.reason]).sort(),[[1,'failed-fill'],[2,'failed-click']])
  assert.ok(records.every(h=>h.steps.length===4))
})

test('初探再次证实控件缺失时，同轮后续断言失败不能继承或改写原操作的次数',async t=>{
  const app=await fixture(t,check('flag'))
  await app.run('explore',opts)
  app.replace('<main>Loading</main>')
  const missing=await app.run('replay',opts)
  assert.equal(missing.history.open,1)
  assert.equal(missing.issues[0].step,1)
  fs.writeFileSync(join(app.root,'.qa-auto','qa-patterns.json'),JSON.stringify({version:1,checks:[]}))
  app.replace(requests=>requests.filter(r=>r==='/').length===2?'<main>Loading</main>':check('flag',broken))
  const mixed=await app.run('explore',opts)
  assert.equal(mixed.recordedFailures,2)
  assert.equal(mixed.changes.new,1)
  assert.equal(mixed.changes.ongoing,1)
  const current=(await app.run('history')).history
  assert.equal(current.find(r=>r.failedStep===1).caseId,missing.issues[0].id)
  assert.deepEqual(current.map(r=>[r.failedStep,r.failures]).sort(),[[1,2],[2,1]])
})

test('初探和复跑在同一选择断言看到不同错误值时保留两条，之后完整复验只操作一次',async t=>{
  const page=value=>'<select data-testid="color" onchange="'+(value?'this.value=\''+value+'\'':"fetch('/one')")+'">'+
    '<option value="red">FirstColor</option><option value="blue">SecondColor</option>'+
    '<option value="green">ThirdColor</option></select>'
  const app=await fixture(t,requests=>page(requests.filter(r=>r==='/').length===2?'red':'green'))
  const found=await app.run('explore',opts)
  assert.equal(found.separateProbes,1)
  assert.equal(found.counts.FAIL,2)
  assert.equal(found.recordedFailures,2)
  assert.equal(found.history.open,2)
  const known=readHistory(cache(app,found.targetId),found.targetId)
  assert.equal(known[0].failedStep,known[1].failedStep)
  assert.notEqual(known[0].failureKey,known[1].failureKey)
  assert.deepEqual(known[0].steps,known[1].steps)
  assert.doesNotMatch(JSON.stringify([known,artifact(found)]),/FirstColor|ThirdColor|green/)
  app.replace(page('green'))
  const same=await app.run('explore',opts)
  assert.equal(same.recordedFailures,1)
  assert.equal(same.changes.ongoing,1)
  assert.equal(same.changes.new,0)
  assert.equal(same.history.open,2)
  app.replace(page())
  const fixed=await app.run('retest',opts)
  assert.equal(fixed.changes.fixed,2)
  assert.equal(fixed.checks,1)
  assert.equal(app.requests.filter(r=>r==='/one').length,1)
})

test('缺陷已持久化但写锁清理失败时，仍准确报告已保存次数并允许同进程继续复验',async t=>{
  const app=await fixture(t,check('flag',broken))
  const unlink=fs.unlinkSync
  const hook=t.mock.method(fs,'unlinkSync',name=>{
    if (/defects-[a-f0-9]+[\\/]\.write\.lock[\\/]/.test(name))
      throw Object.assign(Error('PRIVATE_RELEASE_MESSAGE'),{code:'EIO'})
    return unlink(name)
  })
  syncBuiltinESMExports()
  let stored
  try {stored=await app.run('explore',opts)}
  finally {hook.mock.restore();syncBuiltinESMExports()}
  assert.equal(stored.status,'BLOCKED')
  assert.equal(stored.recordedFailures,1)
  assert.equal(stored.changes.new,1)
  assert.equal(stored.changes.untracked,0)
  assert.equal(stored.history.open,1)
  assert.equal(stored.issues[0].lockCleanupError,true)
  assert.doesNotMatch(JSON.stringify(stored),/PRIVATE_RELEASE/)
  assert.match(fs.readFileSync(stored.file,'utf8'),/写锁清理/)
  const next=await app.run('replay',opts)
  assert.equal(next.status,'FAIL')
  assert.equal(next.changes.ongoing,1)
  assert.equal((await app.run('history')).history[0].failures,2)
  assert.deepEqual(fs.readdirSync(cache(app,stored.targetId),{recursive:true}).filter(f=>f.endsWith('.lock')),[])
})

test('并行失败的历史写入出错时，较快的通过也不能关闭同一缺陷，独立复验仍可恢复',async t=>{
  const app=await fixture(t,check('flag',broken))
  const initial=await app.run('explore',opts)
  assert.equal(initial.history.open,1)
  app.replace(requests=>check('flag',requests.filter(r=>r==='/').length===1?'':broken))
  const rename=fs.renameSync
  const mock=t.mock.method(fs,'renameSync',(temp,file)=>{
    if (/defects-[a-f0-9]+[\\/][a-f0-9]{64}\.json$/.test(file) &&
        JSON.parse(fs.readFileSync(temp,'utf8')).state==='open')
      throw Object.assign(Error('PRIVATE_PERSIST_FAILURE'),{code:'EIO'})
    return rename(temp,file)
  })
  syncBuiltinESMExports()
  let runs
  try {runs=await Promise.all([0,1].map(()=>app.run('retest',{...opts,waitMs:650})))}
  finally {mock.mock.restore();syncBuiltinESMExports()}
  assert.equal(runs.reduce((n,r)=>n+r.changes.fixed,0),0)
  assert.deepEqual(runs.map(r=>r.status).sort(),['BLOCKED','REVIEW'])
  assert.equal(runs.find(r=>r.status==='BLOCKED').changes.untracked,1)
  assert.ok(['concurrent-untracked','verification-pending'].includes(runs.find(r=>r.status==='REVIEW').issues[0].reason))
  assert.equal((await app.run('history')).history[0].state,'open')
  assert.doesNotMatch(JSON.stringify(runs),/PRIVATE_PERSIST/)
  assert.deepEqual(fs.readdirSync(cache(app,initial.targetId)).filter(n=>n.startsWith('.verify-')),[])
  app.replace(check('flag'))
  assert.equal((await app.run('retest',opts)).changes.fixed,1)
})

test('Chrome 复验期间失败进程在锁内退出，旧通过不关单，下次独立复验能正常清理并修复',async t=>{
  const app=await fixture(t,check('flag',broken))
  const initial=await app.run('explore',opts)
  const dir=cache(app,initial.targetId)
  const [history]=readHistory(dir,initial.targetId)
  const job={history,p:'novice',device:{name:'primary'},steps:history.steps,screen:history.screen}
  const lockDir=join(dir,fs.readdirSync(dir).find(n=>n.startsWith('defects-')))
  const module=name=>JSON.stringify(new URL('../auto/'+name+'.mjs',import.meta.url).href)
  let child
  app.replace(()=>{
    child??=spawnSync(process.execPath,['--input-type=module','--eval',
      'import {beginVerification} from '+module('verification')+';'+
      'import {withWriteLock} from '+module('storage')+';'+
      'const job=JSON.parse(process.argv[2]);'+
      'const writer=beginVerification(process.argv[1],[job.history],[job]);'+
      'await writer.settle([{row:{status:"FAIL",step:job.history.failedStep},job}]);'+
      'withWriteLock(process.argv[3],()=>process.exit(43))',dir,JSON.stringify(job),lockDir],
      {windowsHide:true,encoding:'utf8',timeout:10000})
    return check('flag')
  })
  const result=await app.run('retest',opts)
  assert.equal(child.status,43,child.stderr)
  assert.equal(result.status,'REVIEW')
  assert.equal(result.issues[0].reason,'concurrent-exit')
  assert.equal(result.changes.fixed,0)
  assert.equal(result.history.open,1)
  assert.match(fs.readFileSync(result.file,'utf8'),/并行.*异常退出/)
  assert.equal((await app.run('history')).history[0].failures,1)
  const verified=await app.run('retest',opts)
  assert.equal(verified.changes.fixed,1)
  assert.equal(verified.history.open,0)
  assert.deepEqual(fs.readdirSync(dir,{recursive:true}).filter(n=>n.includes('.verify-') || n.endsWith('.lock')),[])
})
