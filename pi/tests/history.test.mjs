import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Worker } from 'node:worker_threads'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { withWriteLock } from '../auto/storage.mjs'
import { commitResult, historySnapshot, readHistory, recordResult } from '../auto/history.mjs'

function fixture(t) {
  const root = resolve(tmpdir())
  const dir = mkdtempSync(join(root, 'qa history '))
  t.after(() => {
    assert.equal(dirname(resolve(dir)), root)
    rmSync(dir, {recursive:true, force:true, maxRetries:3})
  })
  return dir
}
const targetId = 'abcde0123456789a'
const steps = [
  {action:'tree'}, {action:'fill', id:'book', value:'QA Sample'},
  {action:'checkValue', id:'book', value:'QA Sample'},
  {action:'press', role:'textbox',name:'Title',key:'Tab'},
  {action:'focused', id:'add'}, {action:'click',role:'button',name:'Add'},
  {action:'expect', id:'result'}, {action:'toggle',id:'only',checked:true},
  {action:'expanded',id:'panel',expanded:false}, {action:'nativeValid',id:'book'},
  {action:'layout'}, {action:'errors'}
]
const input = {targetId,profile:'keyboard',caseId:'auto-51dcd258a0d5',steps,status:'FAIL',reason:'layout-error'}

test('同目标同画像按规范步骤去重，支持修复、留存与重新打开', t => {
  const dir = fixture(t)
  assert.equal(recordResult(dir,{...input,status:'PASS'}),null)
  assert.deepEqual(readHistory(dir,targetId),[])
  const before = recordResult(dir,input)
  assert.equal(before.state,'open')
  assert.deepEqual(before.steps,steps)
  const repeat = recordResult(dir,{...input,caseId:'other',reason:'second'})
  assert.equal(repeat.fingerprint,before.fingerprint)
  assert.equal(repeat.failures,2)
  assert.equal(recordResult(dir,{...input,status:'BLOCKED'}),null)
  assert.equal(readHistory(dir,targetId).length,1)
  const fixed = recordResult(dir,{...input,status:'PASS'})
  assert.equal(fixed.state,'fixed')
  assert.ok(fixed.fixedAt)
  assert.deepEqual(readHistory(dir,targetId),[fixed])
  assert.equal(recordResult(dir,input).reopens,1)
  assert.equal(readHistory(dir,targetId)[0].state,'open')
})

test('不同目标和操作画像的缺陷互不影响', t => {
  const dir = fixture(t)
  recordResult(dir,input)
  recordResult(dir,{...input,profile:'expert'})
  recordResult(dir,{...input,targetId:'another'})
  assert.equal(readHistory(dir,targetId).length,2)
  assert.equal(readHistory(dir,'another').length,1)
  assert.throws(() => readHistory(dir,'../invalid'))
})

test('不存储页面内容、日志、非合成输入或无法复验的断言', t => {
  const dir = fixture(t)
  const rec = recordResult(dir,{...input,reason:'PRIVATE_MESSAGE @example',log:'PRIVATE_LOG',
    steps:[...steps, {action:'errors',image:'image.png',details:'PRIVATE_TEXT'}]})
  assert.equal(rec.reason,'assertion')
  const [file] = readdirSync(dir,{recursive:true}).filter(s=>s.endsWith('.json'))
  assert.doesNotMatch(readFileSync(join(dir,file),'utf8'),/PRIVATE_|image\.png/)
  for (const extra of [
    {action:'fill',id:'book',value:'person@example.com'}, {action:'unknown'},
    {action:'expect',role:'button',name:'person@example.com'},
    {action:'expect',id:'message',text:'unapproved page content'}
  ]) assert.equal(recordResult(dir,{...input,steps:[...steps,extra]}),null)
  assert.equal(recordResult(dir,{...input,steps:[{action:'click',id:'add'}]}),null)
  assert.equal(readHistory(dir,targetId).length,1)
})

test('检测本地记录意外损坏，拒绝重放变更后的步骤', t => {
  const dir = fixture(t)
  const rec = recordResult(dir,input)
  const file = readdirSync(dir,{recursive:true}).find(s => s.endsWith('.json'))
  writeFileSync(join(dir,file),JSON.stringify({...rec,steps:[{action:'layout'}]}))
  assert.throws(() => readHistory(dir,targetId), /重放/)
})

test('原生历史只保留控件身份摘要，同 ID 同角色换名后不能误判为已修复', async t => {
  const { exploreNative, replayNative }=await import('../auto/native.mjs')
  const dir=fixture(t)
  const target={kind:'windows',dedicated:true}
  const app=name=>async()=>({nodes:[{id:'topItem',role:'Button',name,width:20,height:10,enabled:true}]})
  const [c]=(await exploreNative(target,{},app('About'))).cases
  const rec=recordResult(dir,{...input,steps:c.steps,hints:c.hints})
  assert.ok(rec)
  assert.doesNotMatch(JSON.stringify(rec),/About/)
  const [stored]=readHistory(dir,targetId)
  const altered=await replayNative(target,stored.steps,{},app('Help'))
  assert.equal(altered.status,'FAIL')
  assert.equal(altered.step,2)
  assert.equal((await replayNative(target,stored.steps,{},app('About'))).status,'PASS')
})

test('并行写同一缺陷只生成一条历史，次数准确，修复后只重开一次', async t=>{
  const dir=fixture(t)
  recordResult(dir,input)
  recordResult(dir,{...input,status:'PASS'})
  const workers=5,iterations=12
  const barrier=new SharedArrayBuffer(8)
  const state=new Int32Array(barrier)
  const done=Array.from({length:workers},()=>{
    const worker=new Worker(new URL('./history-writer.mjs',import.meta.url),{workerData:{dir,input,iterations,barrier}})
    return once(worker,'exit').then(([code])=>assert.equal(code,0))
  })
  const finished=Promise.allSettled(done)
  const until=performance.now()+10000
  while (Atomics.load(state,0)<workers && performance.now()<until) {
    const n=Atomics.load(state,0)
    if (n<workers) await Atomics.waitAsync(state,0,n,120).value
  }
  Atomics.store(state,1,1)
  Atomics.notify(state,1)
  for (const result of await finished) if (result.status==='rejected') throw result.reason
  assert.equal(Atomics.load(state,0),workers)
  const records=readHistory(dir,targetId)
  assert.equal(records.length,1)
  assert.equal(records[0].state,'open')
  assert.equal(records[0].failures,1+workers*iterations)
  assert.equal(records[0].reopens,1)
  assert.equal(readdirSync(dir,{recursive:true}).filter(p=>/\.(tmp|lock)$/.test(p)).length,0)
})

test('Windows 短暂占用锁目录和目标文件时只重试文件操作，累计一次后释放锁',t=>{
  const dir=fixture(t)
  const {mkdirSync,renameSync}=fs
  let directories=0,renames=0
  const blocked=()=>{throw Object.assign(Error('占用'),{code:'EPERM'})}
  const acquire=t.mock.method(fs,'mkdirSync',(path,...args)=>{
    if(String(path).endsWith('.write.lock') && ++directories<=2) blocked()
    return mkdirSync(path,...args)
  })
  const replace=t.mock.method(fs,'renameSync',(...args)=>{
    if(String(args[0]).endsWith('.tmp') && ++renames===1) blocked()
    return renameSync(...args)
  })
  syncBuiltinESMExports()
  try {
    const rec=recordResult(dir,input)
    assert.equal(rec.failures,1)
    assert.equal(directories,3)
    assert.equal(renames,2)
    assert.deepEqual(readHistory(dir,targetId),[rec])
  } finally {
    acquire.mock.restore()
    replace.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(recordResult(dir,input).failures,2)
})

test('写入异常后释放锁，不重做写入回调',t=>{
  const dir=fixture(t)
  let attempts=0
  assert.throws(()=>withWriteLock(dir,()=>{
    attempts++
    throw Object.assign(Error('拒绝写入'),{code:'EPERM'})
  }),/拒绝写入/)
  assert.equal(attempts,1)
  assert.equal(withWriteLock(dir,()=>42),42)
  assert.deepEqual(readdirSync(dir),[])
})

test('写入进程在锁内退出后，后续复验可以接管，不留下失效的写入锁',t=>{
  const dir=fixture(t)
  const storage=new URL('../auto/storage.mjs',import.meta.url).href
  const child=spawnSync(process.execPath,['--input-type=module','--eval',
    `import {withWriteLock} from ${JSON.stringify(storage)}
     withWriteLock(process.argv[1],()=>process.exit(41))`,dir],
    {windowsHide:true,timeout:10000,encoding:'utf8'})
  assert.equal(child.status,41,child.stderr)
  assert.ok(readdirSync(dir).includes('.write.lock'))
  assert.equal(withWriteLock(dir,()=>3),3)
  assert.deepEqual(readdirSync(dir),[])
})

test('历史可识别失败步骤，忽略不合法的额外诊断数据，读回记录仍可再次登记',t=>{
  const dir=fixture(t)
  const record=recordResult(dir,{...input,step:2,failureKey:'0123456789abcdef'})
  assert.equal(record.failedStep,2)
  assert.equal(record.failureKey,'0123456789abcdef')
  const again=recordResult(dir,{...record,status:'FAIL'})
  assert.deepEqual(readHistory(dir,targetId),[again])
  const other=recordResult(dir,{...input,step:99,failureKey:'PRIVATE_NON_DIGEST'})
  assert.equal(other.failedStep,undefined)
  assert.equal(other.failureKey,undefined)
  assert.deepEqual(readHistory(dir,targetId),[other])
})

test('进程在写入所有者标记前退出，遗留空锁目录不会阻塞后续写入',t=>{
  const dir=fixture(t)
  fs.mkdirSync(join(dir,'.write.lock'))
  let count=0
  withWriteLock(dir,()=>count++)
  assert.equal(count,1)
  assert.deepEqual(readdirSync(dir),[])
})

test('锁目录不能再次改名时也能释放，已成功的提交不重复写入',t=>{
  const dir=fixture(t)
  const lock=join(dir,'.write.lock')
  const {renameSync}=fs
  const busy=t.mock.method(fs,'renameSync',(from,...args)=>{
    if(from===lock) throw Object.assign(Error('目录正在被读取'),{code:'EPERM'})
    return renameSync(from,...args)
  })
  syncBuiltinESMExports()
  let attempts=0
  try {
    withWriteLock(dir,()=>attempts++)
  } finally {
    busy.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(attempts,1)
  assert.deepEqual(readdirSync(dir),[])
})

test('连续写入时让已排队的写入方先获得锁，避免同一进程反复抢先',async t=>{
  const dir=fixture(t)
  const barrier=new SharedArrayBuffer(12)
  const state=new Int32Array(barrier)
  const worker=new Worker(new URL('./history-writer.mjs',import.meta.url),{workerData:{dir,barrier,queueTest:true}})
  const finished=once(worker,'exit')
  try {
    withWriteLock(dir,()=>{
      Atomics.store(state,1,1)
      Atomics.notify(state,1)
      const until=performance.now()+5000
      while (readdirSync(dir).length<2 && performance.now()<until) Atomics.wait(state,2,0,10)
      assert.equal(readdirSync(dir).length,2)
      // 让等待者经历多次锁竞争，随后由持有者立即尝试第二次写入。
      Atomics.wait(state,2,0,400)
      assert.equal(Atomics.load(state,2),0)
    })
    withWriteLock(dir,()=>Atomics.compareExchange(state,2,0,2))
  } finally {
    await finished
  }
  assert.equal(Atomics.load(state,2),1)
  assert.deepEqual(readdirSync(dir),[])
})

test('其他任务在已知路径更新了失败步号，独立重放应匹配最新记录且不放松旧通过的检查',t=>{
  const dir=fixture(t)
  const path={...input,screen:{width:1200,height:800,touch:false,channel:'chrome'}}
  const before=recordResult(dir,{...path,reason:'failed-fill',step:2,failureKey:'1111111111111111'})
  const snapshot=historySnapshot([before],[])
  const current={...path,step:3,reason:'failed-checkValue',failureKey:'2222222222222222'}
  recordResult(dir,current)
  const fromReplay=commitResult(dir,{...current,caseId:'other',steps:steps.slice(0,3)},snapshot)
  assert.equal(fromReplay.record.fingerprint,before.fingerprint)
  assert.equal(fromReplay.record.failures,3)
  assert.equal(commitResult(dir,{...path,status:'PASS'},snapshot).conflict,true)
  assert.deepEqual(readHistory(dir,targetId),[fromReplay.record])
})

test('历史可保留控件断言的大小写，未知混合大小写文本仍不入库',t=>{
  const dir=fixture(t)
  for (const reason of ['failed-checkValue','failed-nativeValid','failed-checkChoice','failed-TOKEN']) {
    recordResult(dir,{...input,reason})
    assert.equal(readHistory(dir,targetId)[0].reason,reason==='failed-TOKEN'?'assertion':reason)
  }
})

test('归属不唯一、环境或步骤不同、旧路径已有相反观察时都不能借用历史记录',t=>{
  const screen={width:1200,height:800,touch:false,channel:'chrome'}
  const current={...input,screen,step:3,reason:'failed-checkValue',failureKey:'2222222222222222'}
  const fresh={...current,caseId:'new-case',steps:steps.slice(0,3)}
  for (const scenario of ['multiple','device','path','opposite','repair']) {
    const dir=fixture(t)
    const original=recordResult(dir,current)
    const completed=[]
    const next={...fresh}
    if (scenario==='multiple') recordResult(dir,{...current,caseId:'older-case',steps:steps.slice(0,4)})
    if (scenario==='device') next.screen={...screen,touch:true}
    if (scenario==='path') next.steps=[{action:'layout'},...fresh.steps.slice(1)]
    if (scenario==='opposite') completed.push({job:{history:original},row:{status:'BLOCKED',
      timeline:[{status:'PASS'},{status:'PASS'},{status:'PASS'},{status:'BLOCKED'}]}})
    if (scenario==='repair') completed.push({job:{history:original},row:{status:'BLOCKED',repairs:[{step:1}]}})
    const prior=readHistory(dir,targetId)
    const stored=commitResult(dir,next,historySnapshot(prior,completed))
    assert.equal(stored.previous,null,scenario)
    assert.equal(stored.record.caseId,next.caseId,scenario)
    assert.equal(readHistory(dir,targetId).length,prior.length+1,scenario)
  }
})

test('活跃写入者不会被按年龄抢占，超时原因可在 Pi 摘要与报告核对',async t=>{
  const {formatSummary,renderReport}=await import('../auto/report.mjs')
  const dir=fixture(t)
  let reason,attempts=0
  withWriteLock(dir,()=>{
    try {withWriteLock(dir,()=>attempts++)}
    catch(e) {reason=e.message}
    assert.deepEqual(readdirSync(dir),['.write.lock'])
  })
  assert.equal(attempts,0)
  assert.match(reason,/本地测试记录正在写入/)
  const report={status:'BLOCKED',action:'retest',reason,rows:[],file:'test.html'}
  for (const text of [formatSummary(report),renderReport(report)]) assert.match(text,/本地测试记录正在写入/)
  assert.deepEqual(readdirSync(dir),[])
  assert.equal(withWriteLock(dir,()=>1),1)
})

test('同一条路径的独立断言分别计数，任一新增或重开都使旧的通过证据失效',t=>{
  const dir=fixture(t)
  const first={...input,step:3,reason:'failed-checkValue',failureKey:'1111111111111111'}
  const second={...input,step:5,reason:'failed-focused',failureKey:'2222222222222222'}
  const a=recordResult(dir,first)
  const pass={...input,status:'PASS'}
  const single=historySnapshot([a],[])
  const b=commitResult(dir,second,single)
  assert.equal(b.previous,null)
  assert.notEqual(a.caseId,b.record.caseId)
  assert.notEqual(a.fingerprint,b.record.fingerprint)
  assert.equal(commitResult(dir,pass,single).conflict,true)
  const both=readHistory(dir,targetId)
  assert.equal(both.length,2)
  assert.ok(both.every(h=>h.state==='open' && h.failures===1))
  const stale=historySnapshot(both,[])
  assert.equal(recordResult(dir,{...b.record,status:'FAIL'}).failures,2)
  assert.equal(commitResult(dir,pass,stale).conflict,true)
  assert.ok(readHistory(dir,targetId).every(h=>h.state==='open'))
  const fixed=commitResult(dir,pass,historySnapshot(readHistory(dir,targetId),[]))
  assert.deepEqual(fixed.fixedCaseIds.sort(),[a.caseId,b.record.caseId].sort())
  const latest=readHistory(dir,targetId)
  assert.ok(latest.every(h=>h.state==='fixed'))
  const reopened=recordResult(dir,second)
  assert.equal(reopened.caseId,b.record.caseId)
  assert.equal(reopened.failures,3)
  assert.equal(reopened.reopens,1)
  assert.equal(commitResult(dir,pass,historySnapshot(latest,[])).conflict,true)
  assert.deepEqual(readHistory(dir,targetId).find(h=>h.failedStep===3),latest.find(h=>h.failedStep===3))
  const alt=commitResult(dir,{...second,screen:undefined,caseId:'alternate'},historySnapshot(latest,[]))
  assert.equal(alt.record.fingerprint,reopened.fingerprint)
  assert.equal(alt.record.failures,4)
})

test('同路径多个断言共用一次完整复验，损坏或重复的失败步号拒绝重放',t=>{
  const dir=fixture(t)
  const full={...input,screen:{width:1200,height:800,touch:false,channel:'chrome'}}
  const one={...full,step:5,reason:'failed-focused',failureKey:'1111111111111111'}
  const two={...full,step:3,reason:'failed-checkValue',failureKey:'2222222222222222'}
  recordResult(dir,one)
  const b=recordResult(dir,two)
  const snapshot=historySnapshot(readHistory(dir,targetId),[])
  const fromPrefix=commitResult(dir,{...two,steps:steps.slice(0,3)},snapshot)
  assert.equal(fromPrefix.record.fingerprint,b.fingerprint)
  assert.equal(fromPrefix.record.failures,2)
  const [name]=readdirSync(dir,{recursive:true}).filter(f=>f.endsWith('.json'))
  const file=join(dir,name)
  const content=JSON.parse(readFileSync(file,'utf8'))
  assert.equal(content.otherFailures.length,1)
  for (const bad of [null,[],[{...content.otherFailures[0],failedStep:5}],[{...content.otherFailures[0],failedStep:41}]]) {
    writeFileSync(file,JSON.stringify({...content,otherFailures:bad}))
    assert.throws(()=>readHistory(dir,targetId),/重放/)
  }
})

test('初次操作缺失只与紧随其后的同控件断言关联，不吞掉其他控件或更晚的失败',t=>{
  for (const [step,action] of [[3,'expect'],[5,'focused'],[11,'layout']]) {
    const dir=fixture(t)
    const actions=steps.map((s,i)=>i===2 && step===3?{action:'expect',id:'different'}:s)
    const initial={...input,steps:actions,step:2,reason:'failed-fill'}
    recordResult(dir,initial)
    const next=commitResult(dir,{...initial,step,reason:'failed-'+action})
    assert.equal(next.previous,null)
    const records=readHistory(dir,targetId)
    assert.equal(records.length,2)
    assert.ok(records.every(r=>r.failures===1 && r.state==='open'))
  }
})

test('文件写到一半出错时不留下临时文件或覆盖此前的完整版本',t=>{
  const dir=fixture(t)
  const previous=recordResult(dir,input)
  const write=fs.writeFileSync
  const mock=t.mock.method(fs,'writeFileSync',(file,value,...other)=>{
    if (String(file).endsWith('.tmp')) {
      write(file,'{',...other)
      throw Object.assign(Error('interrupted'),{code:'EIO'})
    }
    return write(file,value,...other)
  })
  syncBuiltinESMExports()
  try {assert.throws(()=>recordResult(dir,input),/interrupted/)}
  finally {mock.mock.restore();syncBuiltinESMExports()}
  assert.deepEqual(readHistory(dir,targetId),[previous])
  assert.deepEqual(readdirSync(dir,{recursive:true}).filter(p=>/\.(tmp|lock)$/.test(p)),[])
})

test('刚开始排队也按先后顺序申请锁，避免已有等待者时同时提交目录改名',t=>{
  const dir=fixture(t)
  const read=fs.readdirSync
  const earlier='.'+(Date.now()-1)+'-'+process.pid+'-11111111-1111-4111-8111-111111111111.write.lock'
  let polls=0
  const mock=t.mock.method(fs,'readdirSync',(path,...rest)=>{
    const files=read(path,...rest)
    // 模拟同一进程的另一线程已排队，到第二次查询之前它已完成。
    if (path===dir && ++polls===1) files.push(earlier)
    return files
  })
  syncBuiltinESMExports()
  try {withWriteLock(dir,()=>assert.ok(polls>=2))}
  finally {mock.mock.restore();syncBuiltinESMExports()}
  assert.deepEqual(readdirSync(dir),[])
})

test('已有多个进程依次交接写锁时，排队总时长超过单个持有者时限仍能安全提交',async t=>{
  const dir=fixture(t)
  const barrier=new SharedArrayBuffer(12)
  const state=new Int32Array(barrier)
  Atomics.store(state,1,1)
  const done=Promise.allSettled(Array.from({length:3},()=>{
    const worker=new Worker(new URL('./history-writer.mjs',import.meta.url),{workerData:{dir,barrier,holdMs:1750}})
    return once(worker,'exit').then(([code])=>assert.equal(code,0))
  }))
  const until=performance.now()+5000
  while (readdirSync(dir).length<3 && performance.now()<until) await new Promise(resolve=>setTimeout(resolve,5))
  try {
    assert.equal(readdirSync(dir).length,3)
    const prior=withWriteLock(dir,()=>Atomics.load(state,2))
    assert.equal(prior,3)
  } finally {
    for (const result of await done) if (result.status==='rejected') throw result.reason
  }
  assert.deepEqual(readdirSync(dir),[])
})

test('不宜合并的另一条路径在同一断言提交新失败后，旧完整通过必须待复核',t=>{
  const screen={width:1200,height:800,touch:false,channel:'chrome'}
  for (const scenario of ['fresh','updated','unrelated','other-screen','suffix-only']) {
    const dir=fixture(t)
    const full={...input,screen,reason:'failed-checkValue',step:3}
    const short={...full,steps:steps.slice(0,3),caseId:'alternative'}
    if (scenario==='other-screen') short.screen={...screen,touch:true}
    if (scenario==='unrelated') short.steps=[{action:'layout'},...short.steps.slice(1)]
    if (scenario==='suffix-only') {
      short.steps=[...short.steps,{action:'layout'}]
      short.step=4
      short.reason='failed-layout'
    }
    recordResult(dir,full)
    if (scenario==='updated') recordResult(dir,short)
    const snapshot=historySnapshot(readHistory(dir,targetId),[])
    recordResult(dir,short)
    const committed=commitResult(dir,{...full,status:'PASS'},snapshot)
    const conflict=['fresh','updated'].includes(scenario)
    assert.equal(!!committed.conflict,conflict,scenario)
    const records=readHistory(dir,targetId)
    assert.equal(records.length,2)
    assert.equal(records.filter(h=>h.state==='fixed').length,conflict?0:1,scenario)
  }
})

test('同输入或选择断言的不同错误状态摘要分开计数，交错复发不覆盖先前证据',t=>{
  for (const check of [{action:'checkChoice',id:'color',option:'dddddddddddddddd'},steps[2]]) {
    const dir=fixture(t)
    const sample={...input,steps:[check],reason:'failed-'+check.action,step:1}
    const first={...sample,failureKey:'1111111111111111'}
    const second={...sample,failureKey:'2222222222222222'}
    const initial=recordResult(dir,first)
    const stale=historySnapshot([initial],[])
    const b=commitResult(dir,second,stale)
    assert.equal(b.previous,null)
    assert.equal(commitResult(dir,{...sample,status:'PASS'},stale).conflict,true)
    assert.equal(recordResult(dir,first).failures,2)
    const records=readHistory(dir,targetId)
    assert.equal(records.length,2)
    assert.deepEqual(records.map(r=>[r.failureKey,r.failures]).sort(),[[first.failureKey,2],[second.failureKey,1]])
    assert.equal(commitResult(dir,{...sample,status:'PASS'},historySnapshot(records,[])).fixedCaseIds.length,2)
    assert.equal(recordResult(dir,second).reopens,1)
    assert.equal(readHistory(dir,targetId).find(h=>h.failureKey===first.failureKey).state,'fixed')
  }
})

test('拆分初探前已由另一任务写入来源路径时，锁内复核同源失败，且不借用异源证据',t=>{
  const screen={width:1280,height:800,touch:false,channel:'chrome'}
  const full={...input,screen,step:3,reason:'failed-checkValue',failureKey:'1111111111111111'}
  for (const same of [true,false]) {
    const dir=fixture(t)
    const snapshot=historySnapshot([],[])
    const initial=recordResult(dir,full)
    commitResult(dir,{...full,step:5,reason:'failed-focused',failureKey:'2222222222222222'},snapshot)
    const sourceSteps=same?steps:[{action:'layout'},...steps.slice(1)]
    const result=commitResult(dir,{...full,caseId:'probe',steps:steps.slice(0,3),sourceSteps},snapshot)
    assert.equal(result.record.failures,same?2:1)
    assert.equal(result.record.caseId,same?initial.caseId:'probe')
    assert.equal(readHistory(dir,targetId).length,same?2:3)
  }
})

test('排队过程中退出的子进程不会留下悬空排队标记，其他目录保持原状',t=>{
  const dir=fixture(t)
  const storage=new URL('../auto/storage.mjs',import.meta.url).href
  const unrelated=join(dir,'.not-a-ticket.write.lock')
  fs.mkdirSync(unrelated)
  writeFileSync(join(unrelated,'user-data'),'preserve')
  withWriteLock(dir,()=>{
    const child=spawnSync(process.execPath,['--input-type=module','--eval',
      'import {withWriteLock} from '+JSON.stringify(storage)+';'+
      'Atomics.wait=()=>process.exit(42);withWriteLock(process.argv[1],()=>process.exit(43))',dir],
      {windowsHide:true,encoding:'utf8',timeout:10000})
    assert.equal(child.status,42,child.stderr)
    assert.equal(readdirSync(dir).length,3)
  })
  assert.equal(withWriteLock(dir,()=>7),7)
  assert.equal(readFileSync(join(unrelated,'user-data'),'utf8'),'preserve')
  assert.deepEqual(readdirSync(dir),['.not-a-ticket.write.lock'])
})

test('其他任务刚确认的前序操作失败，不能被相邻断言改写成同一条历史',t=>{
  const dir=fixture(t)
  const first={...input,step:2,reason:'failed-fill'}
  const next={...input,step:3,reason:'failed-checkValue',failureKey:'2222222222222222'}
  const before=recordResult(dir,first)
  const snapshot=historySnapshot([before],[])
  recordResult(dir,first)
  assert.equal(commitResult(dir,next,snapshot).previous,null)
  assert.deepEqual(readHistory(dir,targetId).map(r=>[r.failedStep,r.failures]).sort(),[[2,2],[3,1]])
})

test('申请写锁失败后清理标记也失败，不阻塞本进程后续提交，原始原因保持可见',t=>{
  for (const blockRename of [false,true]) {
    const dir=fixture(t)
    const rename=fs.renameSync
    const fileError=()=>Object.assign(Error('marker cleanup'),{code:'EIO'})
    const admission=Object.assign(Error('admission failed'),{code:'ENOSPC'})
    const move=t.mock.method(fs,'renameSync',(from,to)=>{
      if (to===join(dir,'.write.lock')) throw admission
      if (blockRename) throw fileError()
      return rename(from,to)
    })
    const remove=t.mock.method(fs,'unlinkSync',()=>{throw fileError()})
    syncBuiltinESMExports()
    let calls=0
    try {assert.throws(()=>withWriteLock(dir,()=>calls++),error=>error===admission)}
    finally {remove.mock.restore();move.mock.restore();syncBuiltinESMExports()}
    assert.equal(calls,0)
    assert.equal(readdirSync(dir).length,1)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5)
    withWriteLock(dir,()=>calls++)
    assert.equal(calls,1)
    assert.deepEqual(readdirSync(dir),[])
  }
})

test('同一菜单下大量旧分支未变时，持锁确认修复只重读待更新文件，文件标识缺失时完整复核',t=>{
  const dir=fixture(t)
  const screen={width:1280,height:800,touch:false,channel:'chrome'}
  const branch=i=>({...input,caseId:'branch'+i,screen,step:3,reason:'failed-checkValue',
    steps:[{action:'click',id:'menu'},{action:'fill',id:'input'+i,value:'QA'},
      {action:'checkValue',id:'input'+i,value:'QA'},{action:'layout'}]})
  for (let i=0;i<24;i++) recordResult(dir,branch(i))
  const get=fs.readFileSync,stat=fs.lstatSync
  const file=join(dir,fs.readdirSync(dir)[0])
  const sample=stat(join(file,fs.readdirSync(file)[0]),{bigint:true})
  const initial=historySnapshot(readHistory(dir,targetId),[])
  let reads=0
  const hook=t.mock.method(fs,'readFileSync',(path,...args)=>{
    if (String(path).endsWith('.json')) reads++
    return get(path,...args)
  })
  syncBuiltinESMExports()
  try {
    const first=commitResult(dir,{...branch(0),status:'PASS'},initial)
    assert.equal(first.record.state,'fixed')
    if (sample.ino>0n && sample.dev>0n) assert.equal(reads,1)
    const current=historySnapshot(readHistory(dir,targetId),[])
    const lack=t.mock.method(fs,'lstatSync',(name,...args)=>{
      const s=stat(name,...args)
      if (s && String(name).endsWith('.json')) s.ino=0n
      return s
    })
    syncBuiltinESMExports()
    reads=0
    try {
      const second=commitResult(dir,{...branch(1),status:'PASS'},current)
      assert.equal(second.record.state,'fixed')
      assert.equal(reads,24)
    } finally {lack.mock.restore();syncBuiltinESMExports()}
  } finally {hook.mock.restore();syncBuiltinESMExports()}
})

test('另一路径原子替换后即使时间和大小相同也要核查新失败，历史不含文件属性',t=>{
  const dir=fixture(t)
  const screen={width:1200,height:800,touch:false,channel:'chrome'}
  const full={...input,screen,reason:'failed-checkValue',step:3}
  const short={...full,steps:steps.slice(0,3),caseId:'short'}
  recordResult(dir,full)
  const old=recordResult(dir,short)
  const file=join(dir,fs.readdirSync(dir)[0],old.fingerprint+'.json')
  const previous=readHistory(dir,targetId)
  const original=fs.lstatSync(file,{bigint:true})
  const snapshot=historySnapshot(previous,[])
  recordResult(dir,short)
  const stat=fs.lstatSync
  const hook=t.mock.method(fs,'lstatSync',(name,...args)=>{
    const actual=stat(name,...args)
    if (name===file && args[0]?.bigint) {
      actual.size=original.size
      actual.mtimeNs=original.mtimeNs
      actual.ctimeNs=original.ctimeNs
      actual.birthtimeNs=original.birthtimeNs
    }
    return actual
  })
  syncBuiltinESMExports()
  try {
    assert.equal(commitResult(dir,{...full,status:'PASS'},snapshot).conflict,true)
  } finally {hook.mock.restore();syncBuiltinESMExports()}
  assert.doesNotMatch(JSON.stringify(previous),/mtime|ctime|birthtime|ino"|dev"/)
  assert.ok(readHistory(dir,targetId).every(r=>r.state==='open'))
})

test('旧快照遗漏了同一文件中的附加断言时，不能仅凭文件未变就确认修复',t=>{
  const dir=fixture(t)
  const screen={width:1280,height:800,touch:false,channel:'chrome'}
  const full={...input,screen,reason:'failed-checkValue',step:3}
  const short={...full,steps:steps.slice(0,5),caseId:'other'}
  recordResult(dir,full)
  recordResult(dir,{...short,step:5,reason:'failed-focused'})
  recordResult(dir,short)
  const previous=readHistory(dir,targetId)
  assert.equal(previous.length,3)
  const partial=historySnapshot(previous.filter(r=>!r.pathFingerprint),[])
  const pass={...full,status:'PASS'}
  assert.equal(commitResult(dir,pass,partial).conflict,true)
  assert.equal(commitResult(dir,pass,historySnapshot(previous,[])).record.state,'fixed')
})
