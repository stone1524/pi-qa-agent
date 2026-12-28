import { viewport } from '../web.mjs'
import { historySteps } from './history.mjs'
import { activationKey, compactSample, hash } from './steps.mjs'

export const profiles=['novice','expert','keyboard','mobile']
export const profileKey=(profile,device)=>profile+'.'+device
export const screenFor=t=>({...viewport(t),touch:!!t.touch,channel:t.channel??'chrome'})
const sameScreen=(a,b)=>hash(screenFor(a))===hash(screenFor(b))
const pathKey=(profile,steps,screen)=>hash([profile,steps,screen])
export const primaryTarget=(target,profile,web)=>web && profile==='mobile'
  ? {...target,width:390,height:844,touch:true} : target

function adapt(c,profile) {
  if(profile!=='keyboard' && profile!=='mobile') return c
  const steps=c.steps.map((s,i)=>{
    const key=activationKey(c.hints?.[i]?.role)
    if(profile==='keyboard' && s.action==='click' && key) return {...s,action:'press',key}
    if(profile==='mobile' && s.action==='press' && s.key===key) {
      const {key:ignored,...step}=s
      return {...step,action:'click'}
    }
    return s
  })
  return {...c,kind:profile==='mobile' && c.kind==='keyboard'?'activate':c.kind,steps}
}

function historyDevice(old,name,profile,{target,devices,web},compact) {
  const candidates=[]
  if (name==='primary') candidates.push({name,target:primaryTarget(target,profile,web)})
  if (name==='narrow320' && web) candidates.push(compact)
  candidates.push(...devices.filter(d=>d.name===name))
  if (!web || !old.screen) return candidates[0]
  return candidates.find(d=>sameScreen(d.target,old.screen))??candidates[0]
}

// 规划阶段不访问浏览器或修改历史。先确定实际设备和输入方式，再按路径和环境去重。
export function buildPlan(spec,{action,profile,cases,previous,prior,regenerate}) {
  const {target,devices,web}=spec
  const jobs=[],blocked=[],seen=new Set()
  const history=new Map()
  for (const h of previous) {
    const key=pathKey(h.profile,h.steps,h.screen)
    if (!history.has(key)) history.set(key,[])
    history.get(key).push(h)
  }
  const primary={name:'primary',target:primaryTarget(target,profile,web)}
  const compact={name:'narrow320',target:{...target,width:320,height:760,touch:true}}
  const matrix=action==='matrix'?devices:[primary]
  const mode=d=>!web || action!=='matrix'?profile:d.target.touch?'mobile':profile==='mobile'?'novice':profile

  function enqueue(device,p,c,{executed=false,priority=false}={}) {
    const steps=historySteps(c)
    const scope=profileKey(p,device.name)
    const legacy=pathKey(scope,steps)
    const screen=web && !history.has(legacy)?screenFor(device.target):undefined
    const unique=screen?pathKey(scope,steps,screen):legacy
    if (seen.has(unique)) return
    seen.add(unique)
    const histories=history.get(unique)
    const original=histories?.find(h=>h.state==='open')??histories?.[0]
    jobs.push({device,p,c,executed,steps,screen,priority,history:original,histories})
  }

  // 自定义矩阵可能完全不含初探视口。只把该视口的异常独立列出。
  const probed=web && regenerate && matrix.find(d=>mode(d)===profile && sameScreen(d.target,primary.target))
  if (web && regenerate && !probed) {
    for (const c of cases) if (['FAIL','BLOCKED','REVIEW'].includes(c.probeStatus)) enqueue(primary,profile,c)
  }
  for (const [i,d] of matrix.entries()) {
    const p=mode(d)
    const touch=action==='matrix' && web && p==='mobile' && profile==='keyboard'
    const executed=!web && regenerate && i===0 && hash(d.target)===hash(target)
    for (const c of cases) {
      if (touch && c.kind==='focus') enqueue(d,'keyboard',c)
      else enqueue(d,p,touch?adapt(c,'mobile'):c,{executed})
    }
    if (action==='matrix' && web && !d.target.touch) {
      for (const c of cases) {
        if (c.kind==='activate') enqueue(d,'keyboard',adapt(c,'keyboard'))
        if (c.kind==='input') enqueue(d,'expert',{...c,steps:c.steps.map(s=>s.value?{...s,value:compactSample(s.value)}:s)})
      }
    }
  }
  for (const c of prior) {
    const d=c.narrow?compact:matrix[0]
    const p=c.narrow?'mobile':c.steps.some(s=>s.action==='focused')?'keyboard':mode(d)
    enqueue(d,p,c)
  }

  // 全量回归保留已修复项。只复验未解决项时不调度其他路径。
  if (regenerate || action==='regress' || action==='retest') for (const old of previous) {
    if (action==='retest' && old.state!=='open') continue
    const related=history.get(pathKey(old.profile,old.steps,old.screen))
    if (old!==(related.find(h=>h.state==='open')??related[0])) continue
    const [p,...parts]=old.profile.split('.')
    const name=parts.join('.')
    if (!profiles.includes(p)) continue
    const d=historyDevice(old,name,p,spec,compact)
    if (!d || (web && old.screen && !sameScreen(d.target,old.screen))) {
      blocked.push({id:old.caseId,profile:p,device:name,kind:'regression',executed:false,status:'BLOCKED',
        steps:old.steps.map(s=>({action:s.action})),reason:d?'viewport-changed':'unknown-device',
        expectedScreen:old.screen,screen:d?screenFor(d.target):undefined})
      continue
    }
    const priority=web && action==='regress' && old.state==='open'
    enqueue(d,p,{id:old.caseId,steps:old.steps,kind:'regression'},{priority})
  }

  let priorityCount
  if (web && action==='regress') {
    jobs.sort((a,b)=>Number(b.priority)-Number(a.priority))
    priorityCount=jobs.filter(j=>j.priority).length
  }
  return {jobs,blocked,priorityCount,probeDevice:probed||primary}
}

// 只并发同一台设备上的独立上下文。按计划顺序返回，缺陷库始终由单个写入方更新。
export async function* runBatches(jobs,limit,signal,execute) {
  for (let i=0;i<jobs.length;) {
    signal?.throwIfAborted()
    const batch=[jobs[i++]]
    while (batch.length<limit && i<jobs.length && jobs[i].device.name===batch[0].device.name &&
           jobs[i].priority===batch[0].priority)
      batch.push(jobs[i++])
    const rows=await Promise.all(batch.map(execute))
    for (const [index,row] of rows.entries()) yield {row,job:batch[index]}
  }
}
