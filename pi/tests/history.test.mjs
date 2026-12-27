import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { readHistory, recordResult } from '../auto/history.mjs'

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
