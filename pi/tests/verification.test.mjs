import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import fs,{mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {dirname,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {beginVerification} from '../auto/verification.mjs'

const screen={width:1280,height:800,touch:false,channel:'chrome'}
const steps=[{action:'click',id:'PRIVATE_WIDGET'},{action:'toggle',id:'PRIVATE_WIDGET',checked:true},{action:'layout'}]
const record={state:'open',profile:'novice.primary',steps,screen,failedStep:2,fingerprint:'a'.repeat(64)}
const job={p:'novice',device:{name:'primary'},steps,screen,history:record}

function directory(t) {
  const base=resolve(tmpdir())
  const cache=mkdtempSync(join(base,'qa-peer-'))
  t.after(()=>{
    assert.equal(dirname(resolve(cache)),base)
    rmSync(cache,{recursive:true,force:true,maxRetries:3})
  })
  return cache
}

test('只协调可能覆盖相同断言的同环境任务，标记不含定位信息，主路径与附加记录共用标记',t=>{
  const cache=directory(t)
  const other={...record,pathFingerprint:record.fingerprint,fingerprint:'b'.repeat(64)}
  for (const alternate of [{p:'mobile'},{device:{name:'another'}},{screen:{...screen,touch:true}},
    {steps:[{...steps[0],id:'different'},steps[1]]},{steps:[{...steps[0],action:'press',key:'Space'},steps[1]]}])
    assert.equal(beginVerification(cache,[record],[{...job,...alternate}]),undefined)
  const checkOnly={...record,steps:[steps[1]],failedStep:1}
  assert.equal(beginVerification(cache,[checkOnly],[{...job,steps:[{...steps[1],checked:false}]}]),undefined)
  assert.equal(beginVerification(cache,[{...record,state:'fixed'}],[job]),undefined)
  for (const n of [1,2,3]) {
    const session=beginVerification(cache,[record,other],[{...job,steps:steps.slice(0,n)}])
    const [name]=readdirSync(cache)
    const data=readFileSync(join(cache,name),'utf8')
    assert.doesNotMatch(data,/PRIVATE_WIDGET/)
    assert.deepEqual(JSON.parse(data),[record.fingerprint])
    session.release()
    assert.deepEqual(readdirSync(cache),[])
  }
})

test('同一路径的其他复验超出等待窗口时留待复核，不清理活跃进程的标记',async t=>{
  const cache=directory(t)
  const a=beginVerification(cache,[record],[job])
  const b=beginVerification(cache,[record],[job])
  const row={status:'PASS'}
  await a.settle([{row,job}])
  assert.equal(row.status,'REVIEW')
  assert.equal(row.reason,'verification-pending')
  assert.equal(readdirSync(cache).length,1)
  a.release()
  b.release()
  assert.deepEqual(readdirSync(cache),[])
})

test('意外退出的复验进程不会挡住后续独立复验',async t=>{
  const cache=directory(t)
  const child=spawnSync(process.execPath,['-e','process.stdout.write(String(process.pid))'],{windowsHide:true,encoding:'utf8'})
  assert.equal(child.status,0)
  const name='.verify-'+child.stdout+'-'+randomUUID()+'.json'
  writeFileSync(join(cache,name),JSON.stringify([record.fingerprint]))
  const session=beginVerification(cache,[record],[job])
  const row={status:'PASS'}
  await session.settle([{row,job}])
  assert.equal(row.status,'PASS')
  session.release()
  assert.deepEqual(readdirSync(cache),[])
})

test('旧失败点之前有共同断言时，先覆盖分支，失败落在各自后缀时及时解除等待',async t=>{
  const cache=directory(t)
  const later={...record,failedStep:3}
  const branch={...job,steps:[...steps.slice(0,2),{action:'errors'}],history:undefined}
  for (const step of [2,3]) {
    const other=beginVerification(cache,[later],[branch])
    assert.ok(other,'复跑可能在分支前再次确认同一断言失败')
    assert.equal(readdirSync(cache).length,1)
    await other.settle([{row:{status:'FAIL',step},job:branch}])
    assert.equal(readdirSync(cache).length,Number(step===2))
    other.release()
    assert.deepEqual(readdirSync(cache),[])
  }
})

test('并行任务的失败发生在共同前缀之后时，无须让已验证的短路径继续等待',async t=>{
  const cache=directory(t)
  const short={...record,steps:steps.slice(0,2)}
  const other=beginVerification(cache,[short],[job])
  assert.ok(other)
  await other.settle([{row:{status:'FAIL',step:3},job}])
  assert.deepEqual(readdirSync(cache),[])
  other.release()
})

test('只让重叠且同路径的通过看到未入库失败，后续复验和另一控件不受影响',async t=>{
  const cache=directory(t)
  const other={...record,steps:[{action:'layout'}],failedStep:1,fingerprint:'b'.repeat(64)}
  const alt={...job,history:other,steps:other.steps}
  const records=[record,other]
  const pending=beginVerification(cache,records,[job,alt])
  const writer=beginVerification(cache,records,[job])
  await writer.settle([{job,row:{status:'FAIL',step:2}}])
  writer.release(true)
  const rows=[{job,row:{status:'PASS'}},{job:alt,row:{status:'PASS'}}]
  await pending.settle(rows)
  assert.deepEqual(rows.map(e=>e.row.status),['REVIEW','PASS'])
  assert.equal(rows[0].row.reason,'concurrent-untracked')
  pending.release()
  const fresh=beginVerification(cache,records,[job])
  const row={status:'PASS'}
  await fresh.settle([{job,row}])
  assert.equal(row.status,'PASS')
  fresh.release()
  assert.deepEqual(readdirSync(cache),[])
})

test('并发进程确认失败后异常退出，所有同期读者都复核同一路径，独立分支照常通过',async t=>{
  const cache=directory(t)
  const other={...record,steps:[{action:'layout'}],failedStep:1,fingerprint:'b'.repeat(64)}
  const alt={...job,history:other,steps:other.steps}
  const sessions=[0,1,2].map(()=>beginVerification(cache,[record,other],[job,alt]))
  const module=new URL('../auto/verification.mjs',import.meta.url).href
  const child=spawnSync(process.execPath,['--input-type=module','--eval',
    'import {beginVerification} from '+JSON.stringify(module)+';'+
    'const job=JSON.parse(process.argv[2]);'+
    'const writing=beginVerification(process.argv[1],[job.history],[job]);'+
    'await writing.settle([{row:{status:"FAIL",step:2},job}]);process.exit(42)',
    cache,JSON.stringify(job)],{windowsHide:true,encoding:'utf8',timeout:10000})
  assert.equal(child.status,42,child.stderr)
  // 后来者可清理已退出的进程，但不应顺带清除同时在等结果的任务所需的通知。
  const later=beginVerification(cache,[record],[job])
  later.release()
  const results=await Promise.all(sessions.map(async session=>{
    const entries=[{job,row:{status:'PASS'}},{job:alt,row:{status:'PASS'}}]
    await session.settle(entries)
    session.release()
    return entries.map(e=>[e.row.status,e.row.reason])
  }))
  for (const result of results) assert.deepEqual(result,[['REVIEW','concurrent-exit'],['PASS',undefined]])
  assert.deepEqual(readdirSync(cache),[])
})

test('同批只有一个失败未能入库，不能把已保存的另一项也通知为未入库',async t=>{
  const cache=directory(t)
  const other={...record,steps:[{action:'layout'}],failedStep:1,fingerprint:'b'.repeat(64)}
  const alt={...job,history:other,steps:other.steps}
  const pending=beginVerification(cache,[record,other],[job,alt])
  const writer=beginVerification(cache,[record,other],[job,alt])
  const entries=[{job,row:{status:'FAIL',step:2}},{job:alt,row:{status:'FAIL',step:1}}]
  await writer.settle(entries)
  entries[0].row.change='untracked'
  entries[1].row.change='ongoing'
  writer.release(true)
  const rows=[{job,row:{status:'PASS'}},{job:alt,row:{status:'PASS'}}]
  await pending.settle(rows)
  assert.equal(rows[0].row.reason,'concurrent-untracked')
  // 已保存项交给下一步的写锁内历史快照核查。
  assert.equal(rows[1].row.status,'PASS')
  pending.release()
  assert.deepEqual(readdirSync(cache),[])
})

test('同批部分失败后磁盘仍不可写，沿用已公布的失败范围且不误关，独立复验可恢复',async t=>{
  const cache=directory(t)
  const other={...record,steps:[{action:'layout'}],failedStep:1,fingerprint:'b'.repeat(64)}
  const alt={...job,history:other,steps:other.steps}
  const pending=beginVerification(cache,[record,other],[job,alt])
  const writer=beginVerification(cache,[record,other],[job,alt])
  const entries=[{job,row:{status:'FAIL',step:2}},{job:alt,row:{status:'FAIL',step:1}}]
  await writer.settle(entries)
  entries[0].row.change='untracked'
  entries[1].row.change='ongoing'
  const disk=t.mock.method(fs,'writeFileSync',()=>{throw Object.assign(Error(),{code:'ENOSPC'})})
  syncBuiltinESMExports()
  try {writer.release(true)}
  finally {disk.mock.restore();syncBuiltinESMExports()}
  assert.equal(disk.mock.callCount(),1)
  const rows=[{job,row:{status:'PASS'}},{job:alt,row:{status:'PASS'}}]
  await pending.settle(rows)
  for (const {row} of rows) assert.deepEqual(row,{status:'REVIEW',reason:'concurrent-untracked'})
  pending.release()
  const fresh=beginVerification(cache,[record,other],[job,alt])
  const retry=rows.map(({job})=>({job,row:{status:'PASS'}}))
  await fresh.settle(retry)
  assert.ok(retry.every(({row})=>row.status==='PASS'))
  fresh.release()
  assert.deepEqual(readdirSync(cache),[])
})

test('两个分支共享第一步点击时，操作缺失也能阻止同期误关，分支后失败与原路径无关',async t=>{
  const cache=directory(t)
  for (const next of [{action:'layout'},{...steps[1],checked:false}]) for (const step of [1,2]) {
    const branch={...job,history:undefined,steps:[steps[0],next]}
    const reader=beginVerification(cache,[record],[job])
    const writer=beginVerification(cache,[record],[branch])
    const row={status:'PASS'}
    const waiting=reader.settle([{job,row}])
    await writer.settle([{job:branch,row:{status:'FAIL',step}}])
    writer.release(true)
    await waiting
    if (step===1) assert.deepEqual(row,{status:'REVIEW',reason:'concurrent-untracked'})
    else assert.deepEqual(row,{status:'PASS'})
    reader.release()
    assert.deepEqual(readdirSync(cache),[])
  }
})

test('多个通过同时结算时不替换正在被其他进程读取的标记，等待者仍能收到未入库通知',async t=>{
  const cache=directory(t)
  const readers=Array.from({length:8},()=>beginVerification(cache,[record],[job]))
  const writer=beginVerification(cache,[record],[job])
  await writer.settle([{job,row:{status:'FAIL',step:2}}])
  const rows=readers.map(()=>({status:'PASS'}))
  const rename=fs.renameSync
  const occupied=t.mock.method(fs,'renameSync',(from,to)=>{
    if (fs.existsSync(to)) throw Object.assign(Error('仍有读者打开该文件'),{code:'EPERM'})
    return rename(from,to)
  })
  syncBuiltinESMExports()
  try {
    const waiting=readers.map((reader,i)=>reader.settle([{job,row:rows[i]}]))
    writer.release(true)
    await Promise.all(waiting)
  } finally {occupied.mock.restore();syncBuiltinESMExports()}
  for (const row of rows) assert.deepEqual(row,{status:'REVIEW',reason:'concurrent-untracked'})
  assert.deepEqual(readdirSync(cache),[])
})

test('失败范围缩小时文件短暂被占用超过七次，原子替换成功且只通知真正受影响的分支',async t=>{
  const cache=directory(t)
  const other={...record,steps:[steps[0],{action:'layout'}],fingerprint:'b'.repeat(64)}
  const alt={...job,history:other,steps:other.steps}
  const reader=beginVerification(cache,[record,other],[job,alt])
  const writer=beginVerification(cache,[record,other],[job])
  const rename=fs.renameSync
  let attempts=0
  const occupied=t.mock.method(fs,'renameSync',(from,to)=>{
    if (String(from).endsWith('.tmp') && ++attempts<=8) throw Object.assign(Error('暂时占用'),{code:'EPERM'})
    return rename(from,to)
  })
  syncBuiltinESMExports()
  try {await writer.settle([{job,row:{status:'FAIL',step:2}}])}
  finally {occupied.mock.restore();syncBuiltinESMExports()}
  assert.equal(attempts,9)
  writer.release(true)
  const entries=[job,alt].map(job=>({job,row:{status:'PASS'}}))
  await reader.settle(entries)
  assert.deepEqual(entries.map(e=>e.row.reason),['concurrent-untracked',undefined])
  assert.deepEqual(readdirSync(cache),[])
})

test('等待其他任务时读进程退出，不虚构失败，也不让已退出的等待者长期占用通知',async t=>{
  const cache=directory(t)
  const active=beginVerification(cache,[record],[job])
  const reader=beginVerification(cache,[record],[job])
  const module=new URL('../auto/verification.mjs',import.meta.url).href
  const child=spawnSync(process.execPath,['--input-type=module','--eval',
    'import {beginVerification} from '+JSON.stringify(module)+';'+
    'const job=JSON.parse(process.argv[2]);'+
    'const waiting=beginVerification(process.argv[1],[job.history],[job]);'+
    'waiting.settle([{row:{status:"PASS"},job}]);process.exit(44)',
    cache,JSON.stringify(job)],{windowsHide:true,encoding:'utf8',timeout:10000})
  assert.equal(child.status,44,child.stderr)
  assert.equal(readdirSync(cache).filter(f=>f.endsWith('.waiting.json')).length,1)
  const fresh=beginVerification(cache,[record],[job])
  fresh.release()
  active.release()
  const row={status:'PASS'}
  await reader.settle([{job,row}])
  assert.deepEqual(row,{status:'PASS'})
  assert.deepEqual(readdirSync(cache),[])
})

test('失败范围没有变化时复用已发布的路径，避免重复写入同一标记',async t=>{
  const cache=directory(t)
  const reader=beginVerification(cache,[record],[job])
  const writer=beginVerification(cache,[record],[job])
  const writes=t.mock.method(fs,'writeFileSync')
  syncBuiltinESMExports()
  try {await writer.settle([{job,row:{status:'FAIL',step:2}}])}
  finally {writes.mock.restore();syncBuiltinESMExports()}
  assert.equal(writes.mock.callCount(),0)
  writer.release(true)
  const row={status:'PASS'}
  await reader.settle([{job,row}])
  assert.deepEqual(row,{status:'REVIEW',reason:'concurrent-untracked'})
  assert.deepEqual(readdirSync(cache),[])
})

test('有读者持续打开原文件时，分两次缩小失败范围也无需覆盖旧文件',async t=>{
  const cache=directory(t)
  const histories=[record,...['layout','errors'].map((action,i)=>({...record,steps:[steps[0],{action}],
    fingerprint:(i?'c':'b').repeat(64)}))]
  const jobs=histories.map(history=>({...job,steps:history.steps,history}))
  const readers=[1,2].map(()=>beginVerification(cache,histories,jobs))
  const writer=beginVerification(cache,histories,jobs.slice(0,2))
  const rows=jobs.slice(0,2).map(job=>({job,row:{status:'FAIL',step:2}}))
  const rename=fs.renameSync
  let replacements=0
  const occupied=t.mock.method(fs,'renameSync',(from,to)=>{
    if (fs.existsSync(to)) {
      replacements++
      throw Object.assign(Error('读者占用，不能覆盖'),{code:'EPERM'})
    }
    return rename(from,to)
  })
  syncBuiltinESMExports()
  try {
    await writer.settle(rows)
    rows[0].row.change='untracked'
    rows[1].row.change='ongoing'
    writer.release(true)
  } finally {occupied.mock.restore();syncBuiltinESMExports()}
  assert.equal(replacements,0)
  await Promise.all(readers.map(async reader=>{
    const entries=jobs.map(job=>({job,row:{status:'PASS'}}))
    await reader.settle(entries)
    assert.deepEqual(entries.map(e=>e.row.reason),['concurrent-untracked',undefined,undefined])
  }))
  assert.deepEqual(readdirSync(cache),[])
})

test('进程发布实际失败后退出，按它最后确认的步骤核对，排除共享操作的其他分支',async t=>{
  const cache=directory(t)
  const branch={...record,steps:[steps[0],{action:'layout'}],fingerprint:'b'.repeat(64)}
  const alt={...job,steps:branch.steps,history:branch}
  const reader=beginVerification(cache,[record,branch],[job,alt])
  const module=new URL('../auto/verification.mjs',import.meta.url).href
  const child=spawnSync(process.execPath,['--input-type=module','--eval',
    'import {beginVerification} from '+JSON.stringify(module)+';'+
    'const [job,other]=JSON.parse(process.argv[2]);'+
    'const writer=beginVerification(process.argv[1],[job.history,other],[job]);'+
    'await writer.settle([{job,row:{status:"FAIL",step:2}}]);process.exit(45)',
    cache,JSON.stringify([job,branch])],{windowsHide:true,encoding:'utf8',timeout:10000})
  assert.equal(child.status,45,child.stderr)
  const entries=[job,alt].map(job=>({job,row:{status:'PASS'}}))
  await reader.settle(entries)
  assert.deepEqual(entries.map(e=>e.row.reason),['concurrent-exit',undefined])
  assert.deepEqual(readdirSync(cache),[])
})
