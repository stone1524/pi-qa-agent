import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { discover, hash, replayWeb, snapshot, startWeb } from './explore.mjs'
import { capture, folder, readJSON, resolveTarget, storeDir, writeJSON } from './targets.mjs'
import { exploreNative, replayNative } from './native.mjs'
import { runSoak } from './soak.mjs'
import { readHistory, recordResult } from './history.mjs'
import { visualCheck, reviewPng } from './visual.mjs'
import { renderReport } from './report.mjs'
import { patterns, transfer, updatePatterns } from './patterns.mjs'

const actions=['scan','explore','matrix','replay','history','regress','record','compare','soak','vision']
const profiles=['novice','expert','keyboard','mobile']
const label=(profile,device)=>profile+'.'+device
const totals=rows=>Object.fromEntries(['PASS','FAIL','BLOCKED','REVIEW'].map(s=>[s,rows.filter(r=>r.status===s).length]))
const worst=rows=>!rows.length?'BLOCKED':['BLOCKED','FAIL','REVIEW'].find(k=>rows.some(r=>r.status===k))??'PASS'
const safeError=e=>/^[\u4e00-\u9fff]/.test(e?.message)?e.message.slice(0,140):'无法完成测试，请检查目标、浏览器、依赖和进程状态'
function checkNumber(n,low,high) {
  if(!Number.isInteger(n)||n<low||n>high) throw Error('参数超出支持范围')
  return n
}
function validSuite(items) {
  if(!Array.isArray(items)||items.length>40||!items.length||items.some(c=>
    typeof c?.id!=='string'||!/^[a-z0-9_-]{1,80}$/i.test(c.id)||!Array.isArray(c.steps)||!c.steps.length||
    c.steps.length>40||!c.steps.some(s=>['expect','layout','errors','checkValue','toggle','expanded','focused','nativeValid'].includes(s?.action))))
    throw Error('本地用例集格式无效，需重新探索')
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

function adapt(c,profile) {
  if(profile!=='keyboard') return c
  return {...c,steps:c.steps.map((s,i)=>{
    if(s.action!=='click'||!['button','link','checkbox','tab'].includes(c.hints?.[i]?.role))return s
    return {...s,action:'press',key:c.hints[i].role==='checkbox'?'Space':'Enter'}
  })}
}

export async function campaign(root,req,signal) {
  const {action,ref}=req
  if(!actions.includes(action)) throw Error('未知探索操作')
  root=resolve(root)
  const spec=resolveTarget(root,ref)
  const {config,target,targetId,devices,web}=spec
  const profile=req.profile??config.profile??'novice'
  if(!profiles.includes(profile)) throw Error('未知用户行为模式')
  const desired=profile==='mobile'&&web ? {...target,width:390,height:844,touch:true}:target
  const maxCases=checkNumber(req.maxCases??config.maxCases??10,2,30)
  const maxDepth=checkNumber(req.maxDepth??config.maxDepth??3,1,5)
  const prefer=req.prefer??[]
  if(!Array.isArray(prefer)||prefer.length>20||prefer.some(s=>typeof s!=='string'||!/^[0-9a-f]{16}$/.test(s)))
    throw Error('优先控件编号无效')
  const opts={maxCases,maxDepth,prefer,profile,interact:config.interact===true,signal}
  const start=performance.now()
  const report={action,targetId,startedAt:new Date().toISOString(),rows:[]}
  let browser, out, cases=[], graph
  const usesBrowser=web && action!=='history'
  try {
    if (usesBrowser) {
      browser=await chromium.launch({channel:target.channel??'chrome',headless:true,timeout:15000})
      signal?.addEventListener('abort',()=>browser.close().catch(()=>{}),{once:true})
    }
    if(action==='scan') {
      if(!web) {
        const x=await exploreNative(target,{...opts,interact:false})
        return {status:x.status,targetId,kind:target.kind,available:x.cases.length,reason:x.reason}
      }
      const app=await startWeb(browser,desired,signal)
      try {
        const {rows,count,skipped}=await snapshot(app.page)
        const candidates=rows.filter(n=>n.allowed).slice(0,100).map(n=>({
          key:n.key,role:n.role,required:n.required,expanded:n.expanded,
          ...(config.shareTree===true?{name:n.name}:{})
        }))
        return {status:candidates.length?'PASS':'REVIEW',targetId,count,skipped,candidates}
      } finally { await app.shutdown() }
    }
    if(action==='vision') {
      if(config.allowModelImages!==true)throw Error('该目标没有开启合成画面共享')
      const png=reviewPng(await capture(browser,desired,signal))
      return {kind:web?'web':target.kind,png:png.toString('base64')}
    }
    const base=storeDir(root)
    const cache=folder(base,targetId)
    const suiteFile=join(cache,'suite-'+profile+'.json')
    const previous=readHistory(cache,targetId)
    if(action==='history') return {targetId,history:previous.map(({caseId,profile,state,failures,reason,reopens})=>
      ({caseId,profile,state,failures,reason,reopens}))}
    out=mkdtempSync(join(base,action+'-'))
    if(['record','compare'].includes(action)) {
      if(!web && config.allowVisual!==true) throw Error('原生窗口需要在目标配置中明确开启 allowVisual')
      report.visual=await visualCheck({baseDir:join(cache,'visual'),runDir:out,key:profile+'-initial',
        png:await capture(browser,desired,signal),mode:action,options:config.visual})
      report.status=report.visual.status
      report.reason=report.visual.reason
    } else if(action==='soak') {
      if(!web) throw Error('当前长测仅支持浏览器目标')
      const durationSec=checkNumber(req.durationSec??config.soak?.durationSec??60,1,31*86400)
      report.soak=await soak(browser,desired,{durationSec,intervalMs:config.soak?.intervalMs,
        limits:config.soak?.limits,signal},out)
      report.status=report.soak.status
    } else {
      const regenerate=['explore','matrix'].includes(action)
      if(regenerate) {
        graph=web?await discover(browser,desired,opts):await exploreNative(desired,opts)
        cases=graph.cases
        Object.assign(report,{states:graph.states,edges:graph.edges,skipped:graph.skipped,capped:graph.capped,reason:graph.reason})
        if(cases.length) {
          validSuite(cases)
          writeJSON(suiteFile,{targetId,profile,cases})
        }
      } else if(action==='replay') {
        if(!existsSync(suiteFile)) throw Error('尚未生成这个目标和模式的用例，请先运行 explore')
        const prior=readJSON(suiteFile)
        if(prior.targetId!==targetId||prior.profile!==profile) throw Error('目标或用户行为模式不匹配')
        cases=validSuite(prior.cases)
      }
      const jobs=[]
      const compact={name:'narrow320',target:{...target,width:320,height:760,touch:true}}
      const seen=new Set()
      const enqueue=(device,p,c,executed=false)=>{
        const key=hash([device.name,p,c.steps])
        if(!seen.has(key)){seen.add(key);jobs.push({device,p,c,executed})}
      }
      const matrix=action==='matrix'?devices:[{name:'primary',target:desired}]
      for(const [i,d] of matrix.entries()) {
        const p=web&&d.target.touch?'mobile':profile
        for(const c of cases) enqueue(d,p,c,!web&&regenerate&&i===0&&hash(d.target)===hash(target))
        if(action==='matrix'&&web&&!d.target.touch) {
          for (const c of cases) {
            if(c.kind==='activate') enqueue(d,'keyboard',adapt(c,'keyboard'))
            if(c.kind==='input') enqueue(d,'expert',{...c,steps:c.steps.map(s=>s.value?{...s,value:'QA 42'}:s)})
          }
        }
      }
      if(web && regenerate) {
        const prior=transfer(patterns(base,root),cases)
        report.patterns=prior.map(p=>p.id)
        for(const c of prior) enqueue(c.narrow?compact:matrix[0],c.narrow?'mobile':profile,c)
      }
      // 失败历史包括修复后用例。新页面删除了某个旧控件也不会漏掉已记录的缺陷。
      if(regenerate||action==='regress') for(const old of previous) {
        const [p,...parts]=old.profile.split('.')
        const name=parts.join('.')
        if(!profiles.includes(p)) continue
        const d=name==='primary'?{name,target:p==='mobile'&&web?{...target,touch:true,width:390,height:844}:target}
          :name==='narrow320'&&web?compact:devices.find(d=>d.name===name)
        if(d) enqueue(d,p,{id:old.caseId,steps:old.steps,kind:'regression'})
        else report.rows.push({id:old.caseId,profile:p,device:name,kind:'regression',status:'BLOCKED',reason:'unknown-device'})
      }
      if (!jobs.length) report.reason??=action==='regress'?'暂无可复验的历史用例':'未找到可执行检查'
      writeJSON(join(out,'suite.json'),{targetId,profile,cases:jobs.map(({device,p,c})=>({...c,profile:p,device:device.name}))})
      for(const {device,p,c,executed} of jobs) {
        signal?.throwIfAborted()
        const at=performance.now()
        let result
        try {
          result=web?await replayWeb(browser,device.target,c,p,signal):executed?c:
            await replayNative(device.target,c.steps,{...opts,hints:c.hints})
        } catch {result={status:'BLOCKED',reason:'adapter-unavailable'}}
        if(c.probeStatus==='FAIL' && result.status==='PASS') result={...result,status:'FAIL',reason:'failed-during-discovery'}
        if(c.probeStatus==='BLOCKED') result={...result,status:'BLOCKED',reason:'discovery-blocked'}
        const row={id:c.id,kind:c.kind??'native',steps:c.steps.map(s=>({action:s.action})),profile:p,device:device.name,
          status:result.status,step:result.step,reason:result.reason,probeStatus:c.probeStatus,learned:c.learned,
          repairs:result.repairs??(result.suggestion?[result.suggestion]:[]),durationMs:Math.round(performance.now()-at)}
        report.rows.push(row)
        recordResult(cache,{targetId,profile:label(p,device.name),caseId:c.id,status:row.status,reason:row.reason,steps:c.steps})
      }
      report.status=worst(report.rows)
      if(graph?.status==='BLOCKED') report.status='BLOCKED'
      if((regenerate||action==='replay') && web && cases.length===1 && report.status==='PASS') {
        report.status='REVIEW'
        report.reason='仅运行了页面通用断言，没有可自动交互的控件'
      }
    }
    const history=readHistory(cache,targetId)
    if(web && history.length)updatePatterns(base,root,history)
    report.history={open:history.filter(h=>h.state==='open').length,fixed:history.filter(h=>h.state==='fixed').length}
  } catch(e) {
    if(!out)throw e
    report.status='BLOCKED'
    report.reason=safeError(e)
  } finally { await browser?.close().catch(()=>{}) }
  report.elapsedMs=Math.round(performance.now()-start)
  const file=join(out,'report.html')
  writeJSON(join(out,'report.json'),report)
  const view={...report}
  if(report.visual?.diffFile) view.visual={...report.visual,diffFile:basename(report.visual.diffFile),imageFile:basename(report.visual.imageFile)}
  writeFileSync(file,renderReport(view))
  const result={action,targetId,status:report.status,reason:report.reason,generated:graph?.cases.length,
    states:report.states,transitions:report.edges?.length,capped:report.capped,skipped:report.skipped,
    checks:report.rows.length,counts:totals(report.rows),history:report.history,elapsedMs:report.elapsedMs,
    issues:report.rows.filter(r=>r.status!=='PASS').slice(0,30).map(({id,profile,device,step,status,reason,repairs})=>
      ({id,profile,device,step,status,reason,repairs:repairs?.length})),file}
  if(report.visual) Object.assign(result,{ratio:report.visual.ratio,changed:report.visual.changed})
  if(report.soak) result.soak=report.soak
  return result
}
