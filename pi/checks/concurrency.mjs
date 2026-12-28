// 独立进程共享本机临时历史库。每一轮只在所有进程完成后切换场景，便于精确核对结果。
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {request,serve,withWorkers} from './process-pool.mjs'
import {histogram,options,runStress} from './stress-options.mjs'
import {commitResult,historySnapshot,readHistory} from '../auto/history.mjs'
import {triage} from '../auto/triage.mjs'
import {observedChoice} from '../auto/steps.mjs'

const targetId='local-stress'
const screen={width:1280,height:800,touch:false,channel:'chrome'}
const scenarios=[
  {id:'flag',step:2},{id:'flag',step:4},{id:'other',step:2},
  {id:'flag',step:2,profile:'expert'},{id:'flag',step:2,device:'secondary'},
  {id:'flag',step:2,width:390}
].map(({id,step,profile='novice',device='primary',width=screen.width})=>({
  step,profile,device,screen:{...screen,width},
  steps:[{action:'click',id},{action:'toggle',id,checked:true},
    {action:'click',id},{action:'toggle',id,checked:false},{action:'layout'}]
}))
for (const choice of ['1111111111111111','2222222222222222']) {
  const id='color',option='dddddddddddddddd'
  scenarios.push({step:2,profile:'novice',device:'primary',screen,choice,
    steps:[{action:'choose',id,option},{action:'checkChoice',id,option},{action:'layout'}]})
}
const count=scenarios.length
const scope=s=>s.profile+'.'+s.device
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const matches=(r,s)=>r.profile===scope(s) && same(r.screen,s.screen) && same(r.steps,s.steps)

function attempt(root,phase,index,previous,reverse) {
  const s=scenarios[index]
  const {step,profile,device,screen}=s
  const prefix=s.steps.slice(0,step)
  function entry(status,steps,id) {
    const fail=status==='FAIL'
    const timeline=(fail?prefix:steps).map(({action})=>({action,status:'PASS'}))
    if (fail) Object.assign(timeline.at(-1),{status,diagnostic:'state-mismatch',
      ...(s.choice?{[observedChoice]:s.choice}:{state:{expected:step===2,actual:step!==2}})})
    const row={id,profile,device,screen,status,timeline,executed:true,
      ...(fail?{step,reason:'failed-'+prefix.at(-1).action,diagnostic:'state-mismatch'}:{})}
    const histories=previous.filter(r=>matches(r,{...s,steps}))
    return {job:{steps,screen,histories,history:histories[0]},row}
  }
  const full=status=>entry(status,s.steps,'full-'+index)
  const short=()=>entry('FAIL',prefix,'short-'+index)
  let rows
  if (phase==='fail') rows=[full('FAIL'),short()]
  if (phase==='alias') rows=[short(),entry('FAIL',[...prefix,{action:'errors'}],'other-'+index)]
  if (phase==='conflict') rows=[full('PASS'),short()]
  if (phase==='stale' || phase==='pass') rows=[full('PASS')]
  if (phase==='guard') {
    rows=[full('PASS')]
    if (reverse) rows[0].row.timeline.pop()
  }
  if (reverse && phase!=='fail') rows.reverse()
  const snapshot=historySnapshot(previous,rows)
  const combined=phase==='conflict'?index%3:0
  const start=performance.now()
  let fingerprint
  const {changes,historyError}=triage(rows,(row,job,failureKey,reason)=>{
    const result=commitResult(root,{
      targetId,caseId:row.id,profile:scope(row),screen,steps:job.steps,status:row.status,step:row.step,reason,failureKey
    },snapshot)
    if (row.status==='FAIL') fingerprint=result?.record?.fingerprint
    return result
  },{aborted:(phase==='guard' && !reverse) || combined===1,busy:combined===2})
  const ms=Math.ceil(performance.now()-start)
  assert.equal(historyError,undefined)
  assert.equal(changes.untracked,0)
  if (phase==='fail' || phase==='alias') assert.equal(changes.duplicate,1)
  const review={conflict:['conflicting-evidence','incomplete-verification','page-updating'][combined],
    stale:'concurrent-failure',guard:'incomplete-verification'}[phase]
  if (review) assert.ok(rows.some(({row})=>row.status==='REVIEW' && row.reason===review),phase)
  if (phase==='pass') assert.equal(rows[0].row.status,'PASS')
  return {index,changes,ms,fingerprint}
}

function worker() {
  serve(({root,phase,indices,previous,reverse})=>{
    const batches=indices.map(index=>attempt(root,phase,index,previous,reverse))
    return {batches,rss:process.memoryUsage.rss()}
  })
}

// 在专用临时目录内模拟写入方异常退出，下一波并发请求必须自行恢复。
function abandonLock(root) {
  const [name]=readdirSync(root)
  const dir=join(root,name)
  const storage=new URL('../auto/storage.mjs',import.meta.url).href
  const child=spawnSync(process.execPath,['--input-type=module','--eval',
    'import {withWriteLock} from '+JSON.stringify(storage)+';withWriteLock(process.argv[1],()=>process.exit(41))',dir],
    {windowsHide:true,encoding:'utf8',timeout:10000})
  assert.equal(child.status,41,child.stderr)
  assert.ok(existsSync(join(dir,'.write.lock')))
}

async function exercise(pool,root,config,{signal,progress}) {
  const start=performance.now()
  const startedAt=new Date().toISOString()
  const workers=pool.length
  const perWorker=Math.ceil(count/workers)
  const total=workers*perWorker
  const expected=scenarios.map(()=>({failures:0,reopens:0,state:'fixed'}))
  const assigned=new Map()
  const latency=histogram()
  const changes={new:0,ongoing:0,reopened:0,fixed:0,duplicate:0,untracked:0,inconsistent:0}
  let cycles=0,checkpoints=0,recoveredLocks=0,peakWorkerRss=0,records=[]
  const summary=()=>{
    const elapsedMs=Math.round(performance.now()-start)
    const attempts=total*checkpoints
    return {startedAt,elapsedMs,workers,cycles,attempts,checkpoints,changes,
      requestedSeconds:config.seconds,staleRejected:total*cycles,conflictsRejected:total*cycles,
      guarded:total*cycles,recoveredLocks,peakWorkerRss,
      attemptsPerSecond:Number((1000*attempts/elapsedMs).toFixed(1)),
      latencyMs:latency.summary()}
  }
  const wave=async(phase,previous=records)=>{
    signal.throwIfAborted()
    const tasks=pool.map((child,i)=>{
      const indices=Array.from({length:perWorker},(_,j)=>(cycles+i+workers*j)%count)
      return request(child,{root,phase,indices,previous,reverse:(i+cycles)%2===1})
    })
    const updates=await Promise.all(tasks)
    const failing=['fail','alias','conflict'].includes(phase)
    const before={...changes}
    for (const {batches,rss} of updates) {
      peakWorkerRss=Math.max(peakWorkerRss,rss)
      assert.equal(batches.length,perWorker)
      for (const {index,changes:delta,ms,fingerprint} of batches) {
        if (failing) {
          assert.ok(fingerprint)
          if (!assigned.has(index)) assigned.set(index,fingerprint)
          assert.equal(fingerprint,assigned.get(index),phase+' 记录归属改变')
        }
        for (const key in changes) changes[key]+=delta[key]
        latency.add(ms)
      }
    }
    for (let i=0;i<total;i++) {
      const record=expected[(i+cycles)%count]
      if (failing) {
        if (record.state==='fixed' && record.failures) record.reopens++
        record.state='open'
        record.failures++
      } else if (phase==='pass') record.state='fixed'
    }
    const opened=phase==='fail'?count:0
    assert.equal(changes.new-before.new,cycles?0:opened,phase)
    assert.equal(changes.reopened-before.reopened,cycles?opened:0,phase)
    assert.equal(changes.ongoing-before.ongoing,failing?total-opened:0,phase)
    assert.equal(changes.fixed-before.fixed,phase==='pass'?count:0,phase)
    assert.equal(changes.duplicate-before.duplicate,['fail','alias'].includes(phase)?total:0,phase)
    // 用原始控件、设备、步骤和期望状态独立核账，不调用生产代码的指纹或去重逻辑。
    records=readHistory(root,targetId)
    assert.equal(records.length,count,phase)
    assert.equal(new Set(records.map(r=>r.fingerprint)).size,count,phase)
    assert.equal(new Set(assigned.values()).size,count,phase+' 不同预期场景被合并')
    for (const [i,s] of scenarios.entries()) {
      const actual=records.filter(r=>matches(r,s) && r.failedStep===s.step && r.fingerprint===assigned.get(i))
      assert.equal(actual.length,1,phase+' 场景 '+i)
      const [{failures,reopens,state}]=actual
      assert.deepEqual({failures,reopens,state},expected[i],phase+' 场景 '+i)
    }
    assert.deepEqual(readdirSync(root,{recursive:true}).filter(f=>/\.(tmp|lock)$/.test(f)),[])
    checkpoints++
  }
  do {
    await wave('fail')
    const stale=records
    if (!cycles) abandonLock(root)
    await wave('alias')
    if (!cycles) recoveredLocks++
    await wave('stale',stale)
    await wave('conflict')
    await wave('guard')
    await wave('pass')
    cycles++
    progress(summary())
  } while (config.cycles?cycles<config.cycles:performance.now()-start<config.seconds*1000)
  return {status:'PASS',...summary(),records:scenarios.map((s,index)=>{
    const {state,failures,reopens}=records.find(r=>r.fingerprint===assigned.get(index))
    return {index,profile:s.profile,device:s.device,width:s.screen.width,id:s.steps[0].id,step:s.step,state,failures,reopens}
  })}
}

if (process.send && process.argv[2]==='--worker') worker()
else {
  const config=options(8,48)
  await runStress(config,context=>withWorkers(import.meta.filename,config,context,exercise))
}
