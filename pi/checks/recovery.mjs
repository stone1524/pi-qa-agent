// 每轮新建一个会异常退出的写入进程。其他复验进程持续共享本轮压测的临时历史库。
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {existsSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {beginVerification} from '../auto/verification.mjs'
import {commitResult,historySnapshot,readHistory,recordResult} from '../auto/history.mjs'
import {withWriteLock} from '../auto/storage.mjs'
import {triage} from '../auto/triage.mjs'
import {request,serve,withWorkers} from './process-pool.mjs'
import {histogram,options,runStress} from './stress-options.mjs'

const targetId='recovery'
const screen={width:1280,height:800,touch:false,channel:'chrome'}
const ids=['interrupted','unsaved','saved','clean']
const slots=[...ids.map(id=>[id,3]),['clean',5]]
function failure(id,step=3) {
  const steps=[{action:'click',id:'menu'},{action:'click',id},{action:'toggle',id,checked:true},
    {action:'click',id},{action:'toggle',id,checked:false}]
  return {targetId,caseId:id,profile:'novice.primary',steps,screen,step,status:'FAIL',reason:'failed-toggle'}
}

function session(root,selected,status) {
  const previous=readHistory(root,targetId)
  const entries=selected.map(id=>{
    const histories=previous.filter(h=>h.steps[1].id===id)
    const history=histories.find(h=>!h.pathFingerprint)
    const {steps}=history
    const job={device:{name:'primary'},p:'novice',steps,screen,history,histories}
    const timeline=steps.map(s=>({action:s.action,status:'PASS'}))
    const row={id,status,device:job.device.name,profile:job.p,screen,executed:true,timeline}
    if (status==='FAIL') {
      timeline.length=3
      Object.assign(row,{step:3,reason:'failed-toggle',diagnostic:'state-mismatch'})
      Object.assign(timeline.at(-1),{status,diagnostic:row.diagnostic,state:{expected:true,actual:false}})
    }
    return {job,row}
  })
  const guard=beginVerification(root,previous,entries.map(e=>e.job))
  const snapshot=historySnapshot(previous,entries)
  async function finish() {
    let result
    try {
      await guard.settle(entries)
      result=triage(entries,(row,job,failureKey,reason)=>{
        if (row.status==='FAIL' && row.id==='unsaved') throw Error('模拟单项历史写入异常')
        return commitResult(root,{...failure(row.id),status:row.status,step:row.step,reason,failureKey},snapshot)
      })
      return {rows:entries.map(e=>e.row),...result}
    } finally {guard.release(result?.changes.untracked>0)}
  }
  return {finish,publish:()=>guard.settle(entries)}
}

// 一半在锁内真正终止，一半在成功提交之后、发出完成通知之前终止。
function interrupt() {
  process.once('message',async ({root,lockDir,after})=>{
    await session(root,['interrupted'],'FAIL').publish()
    process.once('message',()=>{
      if (after) {
        assert.ok(recordResult(root,failure('interrupted')))
        process.exit(42)
      }
      withWriteLock(lockDir,()=>process.exit(41))
    })
    process.send({published:true})
  })
}

function reader() {
  let current
  serve(async ({root})=>{
    if (root) {
      assert.ok(!current)
      current=session(root,ids,'PASS')
      return {ready:true}
    }
    const {rows,changes,historyError}=await current.finish()
    current=undefined
    assert.equal(historyError,undefined)
    const reasons=['concurrent-exit','concurrent-untracked','concurrent-failure']
    for (const [i,reason] of reasons.entries()) {
      assert.equal(rows[i].status,'REVIEW',rows[i].id)
      assert.equal(rows[i].reason,reason,rows[i].id)
    }
    assert.equal(rows[3].status,'PASS')
    assert.equal(changes.untracked,0)
    return {fixed:changes.fixed,reviews:rows.slice(0,3).map(r=>r.reason)}
  })
}

async function overlap(root,pool,cycle) {
  const after=cycle%2===0
  const lockDir=join(root,readdirSync(root).find(n=>n.startsWith('defects-')))
  const lock=join(lockDir,'.write.lock')
  const ready=await Promise.all(pool.map(child=>request(child,{root})))
  assert.ok(ready.every(r=>r.ready))
  const mixed=session(root,['unsaved','saved'],'FAIL')
  const child=fork(import.meta.filename,['--interrupt'],{windowsHide:true,execArgv:[],timeout:30000})
  try {
    assert.ok((await request(child,{root,lockDir,after})).published)
    const submit=async()=>{
      const exit=once(child,'exit')
      child.send('stop')
      const [code]=await exit
      assert.equal(code,after?42:41)
      assert.equal(existsSync(lock),!after)
      const {rows,changes,historyError}=await mixed.finish()
      assert.equal(historyError,'history-write-failed')
      assert.equal(changes.ongoing,1)
      assert.equal(changes.untracked,1)
      assert.equal(rows[0].persistenceError,true)
      assert.equal(rows[1].change,'ongoing')
      // 其他复验可能已经重新持锁。全部读者提交后再由 inspect 检查残留。
      return changes.untracked
    }
    const read=()=>Promise.all(pool.map(worker=>request(worker,{finish:true})))
    // 覆盖提交先结束和复验已在等待时写入者才退出两种时序。
    if (cycle%4<2) {
      const missed=await submit()
      return {after,missed,results:await read()}
    }
    const [results,missed]=await Promise.all([read(),submit()])
    return {after,missed,results}
  } finally {
    if (child.pid && child.exitCode===null && child.signalCode===null) child.kill()
  }
}

// 直接按控件、步骤和预置的退出次序独立对账，拒绝多记、漏记、误合并或提前关闭。
function inspect(root,cycle,phase) {
  const records=readHistory(root,targetId)
  assert.equal(records.length,slots.length)
  assert.deepEqual(readdirSync(root,{recursive:true}).filter(n=>n.includes('.verify-') || /\.(tmp|lock)$/.test(n)),[])
  const completed=phase==='seed'?cycle-1:cycle
  return slots.map(([id,step])=>{
    const matches=records.filter(r=>r.steps[1].id===id && r.failedStep===step)
    assert.equal(matches.length,1)
    const {failures,state,reopens}=matches[0]
    const extra=id==='saved'?completed:id==='interrupted'?Math.floor(completed/2):0
    const fixed=phase==='complete' || (phase==='read' && id==='clean')
    assert.equal(failures,cycle+extra,id)
    assert.equal(state,fixed?'fixed':'open',id)
    assert.equal(reopens,cycle-1,id)
    return {id,step,failures,state,reopens}
  })
}

async function exercise(pool,root,config,{signal,progress}) {
  const startedAt=new Date().toISOString(),start=performance.now()
  const latency=histogram()
  const reviews={'concurrent-exit':0,'concurrent-untracked':0,'concurrent-failure':0}
  let cycles=0,checkpoints=0,records
  let exitsBefore=0,exitsAfter=0,reportedUntracked=0,confirmed=0,independentFixes=0
  const summary=()=>({startedAt,elapsedMs:Math.round(performance.now()-start),requestedSeconds:config.seconds,
    workers:pool.length,cycles,checkpoints,exitsBefore,exitsAfter,recoveredLocks:exitsBefore,
    injectedWriteErrors:cycles,reportedUntracked,reviews,confirmed,independentFixes,
    candidatePasses:cycles*pool.length*ids.length,unaffectedPasses:cycles*pool.length,cycleMs:latency.summary()})
  do {
    signal.throwIfAborted()
    const at=performance.now(),cycle=cycles+1
    for (const [id,step] of slots) assert.ok(recordResult(root,failure(id,step)))
    inspect(root,cycle,'seed')
    checkpoints++
    const {after,missed,results}=await overlap(root,pool,cycle)
    const fixes=results.reduce((n,r)=>n+r.fixed,0)
    assert.equal(fixes,2)
    for (const r of results) for (const reason of r.reviews) reviews[reason]++
    if (after) exitsAfter++
    else exitsBefore++
    reportedUntracked+=missed
    confirmed+=fixes
    inspect(root,cycle,'read')
    checkpoints++
    const fresh=await session(root,ids.slice(0,3),'PASS').finish()
    assert.equal(fresh.historyError,undefined)
    assert.equal(fresh.changes.fixed,3)
    independentFixes+=fresh.changes.fixed
    records=inspect(root,cycle,'complete')
    checkpoints++
    cycles++
    latency.add(performance.now()-at)
    progress(summary())
  } while (config.cycles?cycles<config.cycles:performance.now()-start<config.seconds*1000)
  return {status:'PASS',...summary(),records}
}

if (process.send && process.argv[2]==='--interrupt') interrupt()
else if (process.send && process.argv[2]==='--worker') reader()
else {
  const config=options(8,24)
  await runStress(config,context=>withWorkers(import.meta.filename,config,context,exercise))
}
