// 只访问随机回环端口，套件与历史均位于本次创建的临时目录。每批完成后核对并清理报告。
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {XMLParser} from 'fast-xml-parser'
import {campaign} from '../auto/engine.mjs'
import {readHistory} from '../auto/history.mjs'
import {histogram,options,runStress} from './stress-options.mjs'

const config=options(2,6)
const {workers}=config
const ids=['first','second','third']
const xml=new XMLParser({ignoreAttributes:false,attributeNamePrefix:''})
const json=file=>JSON.parse(readFileSync(file,'utf8'))

function localPage() {
  let phase='ready',requests=0,active=0,peak=0
  const server=createServer((req,res)=>{
    if (req.url!=='/') return res.writeHead(204).end()
    peak=Math.max(peak,++active)
    res.once('close',()=>active--)
    const order=++requests
    const fields=ids.map((id,i)=>{
      const broken=phase==='fail' || (i===0 && (phase==='partial' || (phase==='overlap' && order>1)))
      return '<input type="checkbox" data-testid="'+id+'" onclick="'+(broken?'event.preventDefault()':'')+'">'
    })
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'})
    setTimeout(()=>res.end('<!doctype html><title>QA</title><link rel="icon" href="data:,">'+fields.join('')),90)
  })
  return {server,set(phaseName){phase=phaseName;requests=0},get requests(){return requests},get peak(){return peak}}
}

// 每份报告都要与 JSON 时间线和 JUnit 一致，独立检查临时目录边界后才清理。
function inspect(root,r) {
  assert.ok(r.file,JSON.stringify(r))
  const dir=dirname(resolve(r.file))
  assert.equal(dirname(dir),join(root,'.qa-auto'))
  assert.match(basename(dir),/^(explore|replay|retest)-[A-Za-z0-9_-]+$/)
  const report=json(join(dir,'report.json'))
  const suite=xml.parse(readFileSync(r.junit,'utf8')).testsuites
  assert.equal(r.checks,report.rows.length)
  assert.equal(r.executed,r.checks)
  assert.equal(r.checks,Number(suite.tests))
  assert.equal(r.counts.FAIL,Number(suite.failures))
  assert.equal(r.counts.REVIEW,Number(suite.skipped))
  assert.equal(r.counts.BLOCKED,0,JSON.stringify(r))
  assert.equal(r.changes.untracked,0)
  assert.equal(r.counts.FAIL,r.recordedFailures+r.changes.duplicate)
  for (const row of report.rows) {
    assert.ok(row.timeline?.length)
    if (row.status==='FAIL') {
      assert.equal(row.step,2)
      assert.equal(row.timeline.at(-1).status,'FAIL')
      assert.equal(row.diagnostic,'state-mismatch')
    }
    if (row.status==='REVIEW') assert.ok(['concurrent-failure','verification-pending'].includes(row.reason))
  }
  rmSync(dir,{recursive:true,force:true,maxRetries:5})
}

async function exercise(root,page,{signal,progress}) {
  const ref='http://127.0.0.1:'+page.server.address().port+'/'
  const run=action=>campaign(root,{ref,action,replayConcurrency:4,waitMs:350},signal)
  const initial=await run('explore')
  assert.equal(initial.status,'PASS',JSON.stringify(initial))
  const cache=join(root,'.qa-auto',initial.targetId)
  const file=join(cache,'suite-novice.json')
  const suite=json(file)
  const controls=ids.map(id=>suite.cases.find(c=>c.steps[0].id===id))
  assert.ok(controls.every(c=>c?.steps[1].action==='toggle'))
  suite.cases=[...controls,{...controls[0],id:'same-prefix',steps:controls[0].steps.slice(0,2)}]
  writeFileSync(file,JSON.stringify(suite))
  inspect(root,initial)
  const changes={new:0,ongoing:0,reopened:0,fixed:0,duplicate:0,untracked:0}
  const counts={FAIL:0,PASS:0,REVIEW:0,BLOCKED:0}
  const latency=histogram()
  const start=performance.now(),startedAt=new Date().toISOString()
  let cycles=0,executions=0,campaigns=0,overlapReviews=0,checkpoints=0,records=[]
  const summary=()=>({startedAt,elapsedMs:Math.round(performance.now()-start),requestedSeconds:config.seconds,
    workers,replayConcurrency:4,cycles,campaigns,executions,counts,changes,overlapReviews,checkpoints,
    peakRequests:page.peak,campaignMs:latency.summary()})
  async function wave(phase) {
    page.set(phase)
    const action=['fail','partial'].includes(phase)?'replay':'retest'
    const results=await Promise.allSettled(Array.from({length:workers},()=>run(action)))
    const before={...changes}
    let reviews=0
    for (const result of results) {
      if (result.status==='rejected') throw result.reason
      const r=result.value
      inspect(root,r)
      campaigns++
      executions+=r.executed
      latency.add(r.elapsedMs)
      for (const k in counts) counts[k]+=r.counts[k]
      for (const k in changes) changes[k]+=r.changes[k]
      reviews+=r.counts.REVIEW
      if (action==='replay') {
        assert.equal(r.counts.FAIL,phase==='fail'?4:2)
        assert.equal(r.changes.duplicate,1)
      } else assert.equal(r.checks,1)
    }
    assert.equal(page.requests,workers*(action==='replay'?4:1),phase)
    assert.equal(reviews,phase==='overlap'?1:0,phase)
    overlapReviews+=reviews
    const fresh=phase==='fail'?3:0
    assert.equal(changes.new-before.new,cycles?0:fresh)
    assert.equal(changes.reopened-before.reopened,cycles?fresh:0)
    assert.equal(changes.fixed-before.fixed,({partial:2,pass:1})[phase]??0)
    const current=readHistory(cache,initial.targetId)
    assert.equal(current.length,3)
    records=ids.map((id,i)=>{
      const found=current.filter(r=>r.steps[0].id===id)
      assert.equal(found.length,1)
      const [{state,failures,reopens,failedStep}]=found
      const open=phase==='fail' || (i===0 && phase!=='pass')
      const extra=phase==='fail'?0:phase==='partial'?workers:2*workers-1
      const n=i===0?cycles*(3*workers-1)+workers+extra:(cycles+1)*workers
      assert.deepEqual({state,failures,reopens,failedStep},
        {state:open?'open':'fixed',failures:n,reopens:cycles,failedStep:2},phase+' '+id)
      return {id,state,failures,reopens}
    })
    assert.deepEqual(readdirSync(cache,{recursive:true}).filter(f=>f.startsWith('.verify-') || /\.(tmp|lock)$/.test(f)),[])
    checkpoints++
  }
  do {
    for (const phase of ['fail','partial','overlap','pass']) await wave(phase)
    cycles++
    progress(summary())
  } while (config.cycles?cycles<config.cycles:performance.now()-start<config.seconds*1000)
  assert.ok(page.peak>=2)
  return {status:'PASS',...summary(),records}
}

await runStress(config,async context=>{
  const base=resolve(tmpdir())
  const page=localPage()
  const root=mkdtempSync(join(base,'pi-qa-browser-stress-'))
  try {
    page.server.listen(0,'127.0.0.1')
    await once(page.server,'listening')
    return await exercise(root,page,context)
  } finally {
    if (page.server.listening) {
      const done=once(page.server,'close')
      page.server.close()
      page.server.closeAllConnections()
      await done
    }
    assert.equal(dirname(resolve(root)),base)
    rmSync(root,{recursive:true,force:true,maxRetries:5})
  }
})
