import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'

const script=fileURLToPath(new URL('../checks/concurrency.mjs',import.meta.url))
const run=(...args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',windowsHide:true,timeout:60000})

test('压力测试用独立进程核对每轮记录、过时通过、同轮冲突和恢复后的重开',()=>{
  const result=run('--workers','8','--cycles','2')
  assert.equal(result.status,0,result.stderr+result.stdout)
  const summary=JSON.parse(result.stdout.trim().split('\n').at(-1))
  assert.equal(summary.workers,8)
  assert.equal(summary.cycles,2)
  assert.equal(summary.records.length,8)
  assert.equal(summary.changes.new,8)
  assert.equal(summary.records.filter(r=>r.id==='color').length,2)
  assert.equal(summary.changes.reopened,8)
  assert.equal(summary.changes.fixed,16)
  assert.equal(summary.changes.duplicate,32)
  assert.equal(summary.staleRejected,16)
  assert.equal(summary.conflictsRejected,16)
  assert.equal(summary.guarded,16)
  assert.equal(summary.recoveredLocks,1)
  assert.equal(summary.records.reduce((n,r)=>n+r.failures,0),48)
  assert.ok(summary.records.every(r=>r.state==='fixed' && r.reopens===1 && r.failures===6))
  assert.equal(summary.changes.untracked,0)
  assert.equal(summary.checkpoints,12)
  assert.equal(summary.status,'PASS')
})

test('压力参数在创建进程和写文件之前校验',()=>{
  for (const args of [['--workers','1'],['--workers','999'],['--seconds','0'],['--seconds','1.2'],['--cycles','2','--seconds','1']]) {
    const result=run(...args)
    assert.equal(result.status,1)
    assert.match(result.stderr,/参数/)
  }
})

test('真实 Chrome 压测覆盖并发首报、部分修复、先通过后失败和独立复验',()=>{
  const browser=fileURLToPath(new URL('../checks/browser-concurrency.mjs',import.meta.url))
  const result=spawnSync(process.execPath,[browser,'--workers','2','--cycles','1'],
    {encoding:'utf8',windowsHide:true,timeout:90000})
  assert.equal(result.status,0,result.stderr+result.stdout)
  const summary=JSON.parse(result.stdout.trim().split('\n').at(-1))
  assert.equal(summary.status,'PASS')
  assert.equal(summary.cycles,1)
  assert.equal(summary.campaigns,8)
  assert.equal(summary.executions,20)
  assert.equal(summary.changes.new,3)
  assert.equal(summary.changes.reopened,0)
  assert.equal(summary.changes.duplicate,4)
  assert.equal(summary.changes.fixed,3)
  assert.equal(summary.overlapReviews,1)
  assert.ok(summary.peakRequests>=2)
  assert.ok(summary.records.every(r=>r.state==='fixed'))
  assert.deepEqual(summary.records.map(r=>r.failures),[5,2,2])
})

test('长测异常退出时保留最近完整轮，阻止覆盖原报告，不把未完成的统计写成通过',async t=>{
  const {runStress}=await import('../checks/stress-options.mjs')
  t.mock.method(console,'log',()=>{})
  const base=resolve(tmpdir()),dir=mkdtempSync(join(base,'qa-stress-summary-'))
  t.after(()=>{
    assert.equal(dirname(resolve(dir)),base)
    rmSync(dir,{recursive:true,force:true,maxRetries:3})
  })
  const out=join(dir,'status.json')
  const config={workers:2,seconds:120,out}
  const read=()=>JSON.parse(readFileSync(out,'utf8'))
  await assert.rejects(runStress(config,async({progress})=>{
    assert.equal(read().status,'RUNNING')
    const changes={new:3}
    progress({cycles:1,elapsedMs:61000,changes})
    assert.equal(read().cycles,1)
    progress({cycles:2,elapsedMs:64000,changes})
    changes.new=99
    throw Error('PRIVATE_MESSAGE')
  }),/PRIVATE_MESSAGE/)
  const result=read()
  assert.equal(result.status,'FAIL')
  assert.equal(result.cycles,2)
  assert.equal(result.changes.new,3)
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_MESSAGE/)
  const repeat=run('--out',out,'--cycles','1','--workers','2')
  assert.equal(repeat.status,1)
  assert.deepEqual(read(),result)
})

test('异常恢复压测交替在提交前后退出，区分同批写入结果，独立复验只修复一次',()=>{
  const script=fileURLToPath(new URL('../checks/recovery.mjs',import.meta.url))
  const run=spawnSync(process.execPath,[script,'--workers','4','--cycles','4'],
    {encoding:'utf8',windowsHide:true,timeout:60000})
  assert.equal(run.status,0,run.stderr+run.stdout)
  const result=JSON.parse(run.stdout.trim().split('\n').at(-1))
  assert.equal(result.status,'PASS')
  assert.equal(result.cycles,4)
  assert.equal(result.workers,4)
  assert.equal(result.checkpoints,12)
  assert.equal(result.candidatePasses,64)
  assert.equal(result.exitsBefore,2)
  assert.equal(result.exitsAfter,2)
  assert.equal(result.recoveredLocks,2)
  assert.equal(result.injectedWriteErrors,4)
  assert.equal(result.reportedUntracked,4)
  assert.deepEqual(result.reviews,{'concurrent-exit':16,'concurrent-untracked':16,'concurrent-failure':16})
  assert.equal(result.unaffectedPasses,16)
  assert.equal(result.confirmed,8)
  assert.equal(result.independentFixes,12)
  assert.deepEqual(result.records.map(r=>[r.id,r.step,r.failures]),[
    ['interrupted',3,6],['unsaved',3,4],['saved',3,8],['clean',3,4],['clean',5,4]
  ])
  assert.ok(result.records.every(r=>r.state==='fixed' && r.reopens===3))
})
