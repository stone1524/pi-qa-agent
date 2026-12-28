import { messages } from './messages.mjs'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { buildPlan, primaryTarget, profileKey, profiles, runBatches, screenFor } from './plan.mjs'
import { candidatesFor, defaultWaitMs, discover, initialSnapshot, replayWeb, startWeb } from './explore.mjs'
import { capture, folder, readJSON, resolveTarget, storeDir, writeJSON } from './targets.mjs'
import { exploreNative, replayNative } from './native.mjs'
import { runSoak } from './soak.mjs'
import { readHistory, historySnapshot, commitResult } from './history.mjs'
import { beginVerification } from './verification.mjs'
import { assessAttempts, issueSummary, separateProbe, triage } from './triage.mjs'
import { auditSummary } from './accessibility.mjs'
import { visualCheck, reviewPng } from './visual.mjs'
import { renderReport } from './report.mjs'
import { renderJUnit } from './junit.mjs'
import { patterns, transfer, updatePatterns } from './patterns.mjs'
import { assertions } from './steps.mjs'

const actions=['scan','explore','matrix','replay','history','regress','retest','a11y','record','compare','soak','vision']
const totals=rows=>Object.fromEntries(['PASS','FAIL','BLOCKED','REVIEW'].map(s=>[s,rows.filter(r=>r.status===s).length]))
const historyTotals=history=>({open:history.filter(h=>h.state==='open').length,fixed:history.filter(h=>h.state==='fixed').length})
const worst=rows=>!rows.length?'BLOCKED':['BLOCKED','FAIL','REVIEW'].find(k=>rows.some(r=>r.status===k))??'PASS'
const safeError=e=>/^[\u4e00-\u9fff]/.test(e?.message)?e.message.slice(0,140):'无法完成测试，请检查目标、浏览器、依赖和进程状态'
function checkNumber(n,low,high) {
  if(!Number.isInteger(n)||n<low||n>high) throw Error(messages.number)
  return n
}
function validSuite(items) {
  if(!Array.isArray(items)||items.length>40||!items.length||items.some(c=>
    typeof c?.id!=='string'||!/^[a-z0-9_-]{1,80}$/i.test(c.id)||!Array.isArray(c.steps)||!c.steps.length||
    c.steps.length>40||!c.steps.some(s=>assertions.has(s?.action))))
    throw Error(messages.suite)
  return items
}

async function soak(browser,target,opts,outDir) {
  const app=await startWeb(browser,target,opts.signal)
  const cdp=await app.page.context().newCDPSession(app.page)
  try {
    await cdp.send('Performance.enable')
    let first, last
    const data=await runSoak({...opts,outDir,run:async(index,signal)=>{
      signal.throwIfAborted()
      const tree=await app.perform({action:'tree'})
      const layout=await app.perform({action:'layout'})
      const errors=await app.perform({action:'errors'})
      const metrics=Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]))
      first??=metrics
      last=metrics
      return {status:tree.count>0&&layout.ok&&errors.ok?'PASS':'FAIL',metrics:{heapBytes:metrics.JSHeapUsedSize}}
    }})
    if(first && last) data.target.taskTimeMs=Math.round((last.TaskDuration-first.TaskDuration)*1000)
    return data
  } finally {await app.shutdown()}
}

function caseRow({device,p,c},web,result,probe,probeTimeline,durationMs) {
  const verifiedProbe=probe?.probeStatus==='FAIL' && probeTimeline?.at(-1)?.status==='FAIL'
  const onlyProbe=verifiedProbe && result.executed===false
  return {id:c.id,kind:c.kind??'native',steps:c.steps.map(s=>({action:s.action})),profile:p,device:device.name,
    accessibility:result.accessibility,screen:web?screenFor(device.target):undefined,
    ...assessAttempts(result,probe,probeTimeline),
    timeline:result.timeline,executed:onlyProbe || (result.executed??true),learned:c.learned,evidence:result.evidence,
    repairs:result.repairs??[],suggestions:result.suggestion?[result.suggestion]:[],
    durationMs:onlyProbe?probeTimeline.reduce((n,e)=>n+(e.durationMs??0),0):durationMs}
}

const suiteCases=jobs=>jobs.map(({device,p,c})=>({...c,profile:p,device:device.name}))

// 探索中断或后面的批次被取消时，只恢复已经明确失败且尚未参加复跑的初探证据。
function preserveProbes(spec,report,completed,pending,profile,signal) {
  const cases=Array.from(pending.values(),v=>v.c)
  const {jobs,probeDevice}=buildPlan(spec,{action:report.action,profile,cases,previous:[],prior:[],regenerate:true})
  for (const job of jobs) {
    const {device,c,p}=job
    if (device!==probeDevice || p!==profile) continue
    const {timeline}=pending.get(c.id)
    const replay={status:'BLOCKED',executed:false,reason:signal?.aborted?'aborted':'adapter-unavailable'}
    const row=caseRow(job,true,replay,c,timeline,0)
    completed.push({job,row})
    report.rows.push(row)
  }
  report.planned??=report.rows.length
}

export async function campaign(root,req,signal) {
  const {action,ref}=req
  if(!actions.includes(action)) throw Error(messages.action)
  root=resolve(root)
  const spec=resolveTarget(root,ref)
  const {config,target,targetId,web}=spec
  const accessibility=req.accessibility??config.accessibility??false
  if (typeof accessibility!=='boolean') throw Error(messages.auditOption)
  if (!web && (action==='a11y' || accessibility)) throw Error(messages.webAudit)
  const profile=req.profile??config.profile??'novice'
  if(!profiles.includes(profile)) throw Error(messages.profile)
  const desired=primaryTarget(target,profile,web)
  const maxCases=checkNumber(req.maxCases??config.maxCases??10,2,30)
  const maxDepth=checkNumber(req.maxDepth??config.maxDepth??3,1,5)
  const waitMs=checkNumber(req.waitMs??config.waitMs??defaultWaitMs,100,5000)
  const replayConcurrency=checkNumber(req.replayConcurrency??config.replayConcurrency??1,1,web?4:1)
  const prefer=req.prefer??[]
  if(!Array.isArray(prefer)||prefer.length>20||prefer.some(s=>typeof s!=='string'||!/^[0-9a-f]{16}$/.test(s)))
    throw Error(messages.prefer)
  const opts={maxCases,maxDepth,waitMs,prefer,profile,accessibility,interact:config.interact===true,signal}
  const start=performance.now()
  const report={action,targetId,startedAt:new Date().toISOString(),rows:[]}
  let browser, out, cases=[], graph, verification, auditPlan=0
  const historical=action==='regress'||action==='retest'
  const abort=()=>browser?.close().catch(()=>{})
  async function launch() {
    browser=await chromium.launch({channel:target.channel??'chrome',headless:true,timeout:15000})
    signal?.throwIfAborted()
    signal?.addEventListener('abort',abort,{once:true})
  }
  try {
    signal?.throwIfAborted()
    if (web && !historical && action!=='history' && action!=='replay') await launch()
    if(action==='scan') {
      if(!web) {
        const x=await exploreNative(target,{...opts,interact:false})
        return {status:x.status,targetId,kind:target.kind,available:x.cases.length,reason:x.reason}
      }
      const app=await startWeb(browser,desired,signal)
      try {
        const {rows,count,skipped,truncated,busy}=await initialSnapshot(app.page,opts)
        const available=rows.filter(n=>n.allowed)
        const candidates=candidatesFor(available.slice(0,100),profile,config.shareTree===true)
        const omitted=available.length-candidates.length
        return {status:candidates.length&&!busy?'PASS':'REVIEW',targetId,count,skipped,candidates,busy,
          reason:busy?'page-updating':undefined,available:available.length,omitted,truncated,capped:truncated||omitted>0||busy}
      } finally { await app.shutdown() }
    }
    if(action==='vision') {
      if(config.allowModelImages!==true)throw Error(messages.imageSharing)
      const png=reviewPng(await capture(browser,desired,signal))
      return {kind:web?'web':target.kind,png:png.toString('base64')}
    }
    const base=storeDir(root)
    const cache=folder(base,targetId)
    const suiteFile=join(cache,'suite-'+profile+'.json')
    const previous=readHistory(cache,targetId)
    if(action==='history') return {targetId,history:previous.map(({caseId,profile,state,failures,reason,failedStep,reopens,screen})=>
      ({caseId,profile,state,failures,reason,failedStep,reopens,screen}))}
    out=mkdtempSync(join(base,action+'-'))
    if(['record','compare'].includes(action)) {
      if(!web && config.allowVisual!==true) throw Error(messages.nativeVisual)
      report.visual=await visualCheck({baseDir:join(cache,'visual'),runDir:out,key:profile+'-initial',
        png:await capture(browser,desired,signal),mode:action,options:config.visual})
      report.status=report.visual.status
      report.reason=report.visual.reason
    } else if(action==='soak') {
      if(!web) throw Error(messages.webSoak)
      const durationSec=checkNumber(req.durationSec??config.soak?.durationSec??60,1,31*86400)
      report.soak=await soak(browser,desired,{durationSec,intervalMs:config.soak?.intervalMs,
        limits:config.soak?.limits,signal},out)
      report.status=report.soak.status
    } else {
      const regenerate=['explore','matrix'].includes(action)
      report.replayConcurrency=replayConcurrency
      const pending=new Map(),completed=[]
      const onProbeFailure=(c,timeline)=>pending.set(c.id,{c,timeline})
      let replayStart
      try {
        if(regenerate) {
          verification=beginVerification(cache,previous)
          const discoveryStart=performance.now()
          graph=web?await discover(browser,desired,{...opts,onProbeFailure}):await exploreNative(desired,opts)
          report.discoveryMs=Math.round(performance.now()-discoveryStart)
          cases=graph.cases
          Object.assign(report,{generated:cases.length,states:graph.states,edges:graph.edges,skipped:graph.skipped,
            capped:graph.capped,coverage:graph.coverage,reason:graph.reason})
          if(cases.length) {
            validSuite(cases)
            writeJSON(suiteFile,{targetId,profile,cases})
          }
        } else if(action==='a11y') {
          cases=[{id:'a11y-initial',kind:'accessibility',steps:[{action:'accessibility'}]}]
        } else if(action==='replay') {
          if(!existsSync(suiteFile)) throw Error(messages.noSuite)
          const prior=readJSON(suiteFile)
          if(prior.targetId!==targetId||prior.profile!==profile) throw Error(messages.mismatch)
          cases=validSuite(prior.cases)
        }
        const prior=web && regenerate?transfer(patterns(base,root),cases):[]
        if (web && regenerate) report.patterns=prior.map(p=>p.id)
        const {jobs,blocked,probeDevice,priorityCount}=buildPlan(spec,{action,profile,cases,previous,prior,regenerate})
        report.rows=blocked
        report.priorityCount=priorityCount
        if (!jobs.length && !report.rows.length)
          report.reason??=action==='retest'?messages.noOpen:action==='regress'?'暂无可复验的历史用例':'未找到可执行检查'
        writeJSON(join(out,'suite.json'),{targetId,profile,cases:suiteCases(jobs)})
        report.planned=jobs.length+report.rows.length
        if (!regenerate) verification=beginVerification(cache,previous,jobs)
        const hasAudit=item=>item.steps.some(s=>s.action==='accessibility')
        auditPlan=jobs.filter(hasAudit).length+report.rows.filter(hasAudit).length
        if (web && jobs.length && !browser) await launch()
        replayStart=performance.now()
        const execute=async job=>{
          const {device,p,c,executed,steps}=job
          const at=performance.now()
          let result
          try {
            // 旧套件与历史回归都要核实 ID 对应的身份。规划后的步骤已合入原始定位提示。
            const unverified=c.kind==='regression' || action==='replay'
              ? steps.findIndex(s=>s.id && !s.identity && (web || s.action==='click')) : -1
            if (unverified>=0) result={status:'REVIEW',executed:false,reason:'identity-unverified',step:unverified+1}
            else if(web) result=await replayWeb(browser,device.target,c,p,signal,waitMs)
            else result=executed?c:await replayNative(device.target,c.steps,{...opts,hints:c.hints})
          } catch {result={status:'BLOCKED',executed:false,reason:signal?.aborted?'aborted':'adapter-unavailable'}}
          // 套件保留生成时的证据。历史探测结果不能覆盖另一次独立复验。
          const probe=regenerate && device===probeDevice && p===profile?c:undefined
          return caseRow(job,web,result,probe,probe && graph.probes?.get(c.id),Math.round(performance.now()-at))
        }
        for await(const entry of runBatches(jobs,replayConcurrency,signal,execute)) {
          report.rows.push(entry.row)
          completed.push(entry)
          if (entry.row.probeStatus) pending.delete(entry.row.id)
          const probe=separateProbe(entry)
          if (probe) {
            completed.push(probe)
            report.rows.push(probe.row)
            report.separateProbes=(report.separateProbes??0)+1
            report.planned++
          }
        }
      } finally {
        if (pending.size) preserveProbes(spec,report,completed,pending,profile,signal)
        let verificationError
        try {await verification?.settle(completed,signal)}
        catch {verificationError='verification-unavailable'}
        const snapshot=historySnapshot(previous,completed)
        Object.assign(report,triage(completed,(row,job,failureKey,reason)=>commitResult(cache,{
          targetId,profile:profileKey(row.profile,row.device),caseId:row.id,status:row.status,
          reason,step:row.step,failureKey,diagnostic:row.diagnostic,steps:job.steps,screen:job.screen,
          sourceSteps:job.sourceSteps,confirmedProbeStep:row.probeStatus==='FAIL'?row.probeStep:undefined
        },snapshot),{aborted:signal?.aborted || !!verificationError,busy:report.coverage?.busy}))
        report.historyError??=verificationError
        if (signal?.aborted) report.history=historyTotals(readHistory(cache,targetId))
        if (pending.size && !existsSync(join(out,'suite.json'))) {
          report.partialSuite=true
          writeJSON(join(out,'suite.json'),{targetId,profile,partial:true,cases:suiteCases(completed.map(e=>e.job))})
        }
        if (replayStart!=null) report.replayMs=Math.round(performance.now()-replayStart)
      }
      signal?.throwIfAborted()
      report.status=worst(report.rows)
      if (report.historyError) {
        report.status='BLOCKED'
        report.reason=report.historyError
      }
      if(graph?.status==='BLOCKED') report.status='BLOCKED'
      if(report.coverage?.busy && ['PASS','REVIEW'].includes(report.status)) {
        report.status='REVIEW'
        report.reason='page-updating'
      }
      if((regenerate||action==='replay') && web && cases.length===1 && report.status==='PASS' &&
          cases[0].steps.every(s=>['tree','layout','errors','accessibility'].includes(s.action))) {
        report.status='REVIEW'
        report.reason='仅运行了页面通用断言，没有可自动交互的控件'
      }
    }
    const history=readHistory(cache,targetId)
    report.history=historyTotals(history)
    if(web && history.length)updatePatterns(base,root,history)
  } catch(e) {
    if(!out)throw e
    report.status='BLOCKED'
    report.reason=signal?.aborted?'aborted':safeError(e)
  } finally {
    signal?.removeEventListener('abort',abort)
    try {verification?.release(report.changes?.untracked>0)}
    catch {
      report.status='BLOCKED'
      report.reason='verification-unavailable'
    }
    await browser?.close().catch(()=>{})
  }
  report.elapsedMs=Math.round(performance.now()-start)
  report.counts=totals(report.rows)
  report.accessibility=auditSummary(report.rows,auditPlan)
  if(report.planned!=null) report.executed=report.rows.filter(r=>r.executed!==false).length
  const file=join(out,'report.html')
  if (['explore','matrix','replay','regress','retest','a11y'].includes(action)) {
    report.junit=join(out,'junit.xml')
    writeFileSync(report.junit,renderJUnit(report))
  }
  writeJSON(join(out,'report.json'),report)
  const view={...report,suiteAvailable:existsSync(join(out,'suite.json'))}
  if(report.visual?.diffFile) view.visual={...report.visual,diffFile:basename(report.visual.diffFile),imageFile:basename(report.visual.imageFile)}
  writeFileSync(file,renderReport(view))
  const result={action,targetId,status:report.status,reason:report.reason,generated:report.generated,coverage:report.coverage,
    states:report.states,transitions:report.edges?.length,capped:report.capped,skipped:report.skipped,
    planned:report.planned,executed:report.executed,separateProbes:report.separateProbes,priorityCount:report.priorityCount,replayConcurrency:report.replayConcurrency,discoveryMs:report.discoveryMs,replayMs:report.replayMs,
    checks:report.rows.length,counts:report.counts,recordedFailures:report.recordedFailures,history:report.history,elapsedMs:report.elapsedMs,
    junit:report.junit,accessibility:report.accessibility,changes:report.changes,failureGroups:report.failureGroups?.slice(0,10),groupCount:report.failureGroups?.length,
    issues:report.rows.filter(r=>r.status!=='PASS').slice(0,30).map(issueSummary),file}
  if(report.visual) Object.assign(result,{ratio:report.visual.ratio,changed:report.visual.changed})
  if(report.soak) result.soak=report.soak
  return result
}
