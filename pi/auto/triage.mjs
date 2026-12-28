import { assertions, hash, observedChoice } from './steps.mjs'
import { messages } from './messages.mjs'
import { LockCleanupError } from './storage.mjs'

// 只合并同一轮、同一环境的初探和复跑。受阻的阶段没有提供反向断言。
export function assessAttempts(replay,probe,probeTimeline) {
  const {status,step,reason,diagnostic}=replay
  const verdict={status,step,reason,diagnostic}
  if (!probe?.probeStatus) return verdict
  const {probeStatus,probeReason,probeStep}=probe
  const firstDiagnostic=probeTimeline?.at(-1)?.diagnostic
  const inconsistent=probeTimeline?.some((entry,i)=>{
    const other=replay.timeline?.[i]
    return entry.action===other?.action &&
      ((entry.status==='FAIL' && other.status==='PASS') || (entry.status==='PASS' && other.status==='FAIL'))
  })
  const attempts={probeStatus,probeReason,probeStep,probeTimeline,probeRepairs:probe.probeRepairs?.length,
    replayStatus:status,inconsistent}
  if (reason!=='aborted' || probeStatus==='FAIL') {
    if (probeStatus==='FAIL' && status==='BLOCKED')
      attempts.interruption={phase:'replay',step,reason,diagnostic}
    if (probeStatus==='BLOCKED' && status==='FAIL')
      attempts.interruption={phase:'probe',step:probeStep,reason:probeReason,diagnostic:firstDiagnostic}
    if (status!=='FAIL' && (probeStatus==='FAIL' || probeStatus==='BLOCKED' ||
        (probeStatus==='REVIEW' && status==='PASS'))) {
      verdict.status=probeStatus
      verdict.step=probeStep
      verdict.diagnostic=firstDiagnostic
      verdict.reason=probeStatus==='FAIL'?'failed-during-discovery':
        probeStatus==='BLOCKED'?'discovery-blocked':probeReason??'locator-changed'
    }
  }
  return {...verdict,...attempts}
}

const observedState=event=>event?.state??event?.[observedChoice]

function distinctMismatch(first,second) {
  if (!['checkChoice','checkValue'].includes(first.action) || first.action!==second?.action ||
      first.diagnostic!=='state-mismatch' || second.diagnostic!=='state-mismatch') return false
  const a=observedState(first),b=observedState(second)
  return a!==undefined && b!==undefined && JSON.stringify(a)!==JSON.stringify(b)
}

// 两个阶段停在不同的失败点或证实不同的错误状态时，保留独立的初探证据。
export function separateProbe({row,job}) {
  const step=row.probeStep
  const event=row.probeTimeline?.[step-1]
  if (row.probeStatus!=='FAIL' || row.replayStatus!=='FAIL' || event?.status!=='FAIL' ||
      job.steps[step-1]?.action!==event.action || (step===row.step && !distinctMismatch(event,row.timeline?.[step-1]))) return
  const prefix=job.steps.slice(0,step)
  const id='probe-'+hash([row.id,prefix])
  const known=(job.histories??[job.history]).some(h=>h?.failedStep===step && h.reason===row.probeReason)
  const source=known || step===row.step || !assertions.has(event.action)?job:
    {steps:prefix,sourceSteps:job.steps,screen:job.screen,device:job.device,p:job.p}
  return {job:source,row:{
    id,kind:'probe',sourceCaseId:row.id,device:row.device,profile:row.profile,screen:row.screen,
    status:'FAIL',reason:row.probeReason,diagnostic:event.diagnostic,step,steps:row.steps.slice(0,step),
    probeTimeline:row.probeTimeline,probeRepairs:row.probeRepairs,executed:true,
    durationMs:row.probeTimeline.reduce((n,e)=>n+(e.durationMs??0),0)
  }}
}

// 历史区分独立失败的断言，症状分组用于阅读报告。两个口径独立。
function changeOf(status,record,previous) {
  if (status==='FAIL') {
    if (!record) return 'untracked'
    if (!previous) return 'new'
    return previous.state==='fixed'?'reopened':'ongoing'
  }
  if (status==='PASS' && previous?.state==='open' && record?.state==='fixed') return 'fixed'
}

function symptom(row,steps,reason) {
  const step=steps[row.step-1]
  // 只对同一个控件和预期归组。浏览器错误按出现的类型区分，绝不读取原始日志。
  const categories=['js','console','http'].filter(k=>row.evidence?.[k]>0)
  const rules=row.accessibility?.violations.map(rule=>rule.id).sort()
  return hash([reason,row.diagnostic,step??row.id,categories,rules])
}

// 仅合并本轮同一环境、同一已执行路径、同一步直接观察到的同种失败。
// 不同设备、不同前置操作、后续第二次切换才失败或不同期望都独立保留。
function stoppedPath(row,steps,reason,timeline) {
  if (row.status!=='FAIL' || !row.screen || !Number.isInteger(row.step) ||
      row.repairs?.length || row.probeRepairs || row.inconsistent) return
  const event=timeline?.[row.step-1]
  if (event?.status!=='FAIL' || !event.diagnostic || event.action!==steps[row.step-1]?.action) return
  const state=observedState(event)
  if (event.diagnostic==='state-mismatch' && ['checkValue','checkChoice'].includes(event.action) && !state) return
  if (event.diagnostic==='identity-changed') return
  return hash([row.device,row.profile,row.screen,steps.slice(0,row.step),
    reason,event.diagnostic,state??row.evidence?.overflowPx])
}

// 初探已失败但复跑被阻塞时，报告仍展示两个阶段。归组和历史都以实际失败的阶段为准。
function observation(row,steps) {
  const fromProbe=row.reason==='failed-during-discovery'
  const reason=fromProbe?row.probeReason:row.reason
  const timeline=fromProbe || row.kind==='probe'?row.probeTimeline:row.timeline
  return {reason,key:stoppedPath(row,steps,reason,timeline)}
}

// 优先记回本轮再次复现的路径。若旧路径已越过原失败步，在后续步骤失败，也优先于新补测。
// 本轮还没执行到的旧失败不能据此判为复现。
function historyPriority(row,job,{key,reason},prior) {
  if (!key || !prior) return 0
  if (prior.failedStep!==undefined) {
    if (prior.failedStep===row.step && prior.reason===reason) return prior.failureKey===key ? 3 : 2
    return prior.failedStep<=row.step ? 1 : 0
  }
  // 旧版未写入失败步号，只有动作唯一时才能定位。
  const action=job.steps[row.step-1].action
  return prior.reason===reason && reason==='failed-'+action && job.steps.filter(s=>s.action===action).length===1 ? 2 : 0
}

const atStep=(row,job,step)=>JSON.stringify([row.device,row.profile,row.screen,job.steps.slice(0,step)])

// 未完整执行、取消或同轮同一断言有反证时，不用这次通过关闭历史记录。
function protectRepairs(completed,aborted,busy) {
  const failures=new Set()
  for (const {row,job} of completed) {
    if (row.status==='FAIL' && row.screen && Number.isInteger(row.step))
      failures.add(atStep(row,job,row.step))
  }
  for (const {row,job} of completed) {
    if (!job.history || (row.status!=='PASS' &&
        !['verification-pending','concurrent-untracked','concurrent-exit'].includes(row.reason))) continue
    const incomplete=row.screen && (row.timeline?.length!==job.steps.length ||
      row.timeline.some((e,i)=>e.status!=='PASS' || e.action!==job.steps[i].action))
    const unverified=incomplete || row.executed===false || row.repairs?.length || row.probeRepairs
    // 取消、页面忙碌或等待其他任务，只影响修复判定。仍要把同轮已确认的失败记回原路径。
    if (!unverified && row.screen && failures.size) {
      const conflicts=[]
      for (let i=1;i<=job.steps.length;i++) if (failures.has(atStep(row,job,i))) conflicts.push(i)
      if (conflicts.length) row.conflictingSteps=conflicts
    }
    if (row.status!=='PASS') continue
    if (busy) Object.assign(row,{status:'REVIEW',reason:'page-updating'})
    else if (aborted || unverified) Object.assign(row,{status:'REVIEW',reason:'incomplete-verification'})
    else if (row.conflictingSteps)
      Object.assign(row,{status:'REVIEW',step:row.conflictingSteps[0],reason:'conflicting-evidence'})
  }
}

// 先完成登记再标记重复，排在后面的原路径可能写盘失败，其他独立失败仍须逐项登记。
function persist(completed,paths,owners,save) {
  let historyError
  for (const {row,job} of completed) {
    const item=paths.get(row)
    const {key,reason}=item
    const owner=owners.get(key)?.row
    if (owner && owner!==row) continue
    if (!['PASS','FAIL'].includes(row.status)) continue
    try {
      item.commit=save(row,job,key,reason)
    } catch (error) {
      if (error instanceof LockCleanupError) {
        item.commit=error.result
        historyError??=messages.lockCleanup
        row.lockCleanupError=true
      } else {
        historyError??=error?.message===messages.writeBusy?messages.writeBusy:'history-write-failed'
        row.persistenceError=true
        if (row.status==='PASS') Object.assign(row,{status:'REVIEW',reason:'history-write-failed'})
        if (key) owners.set(key,{row})
        continue
      }
    }
    if (item.commit?.conflict) Object.assign(row,{status:'REVIEW',reason:'concurrent-failure'})
    if (key && item.commit?.record) owners.set(key,{row})
  }
  return historyError
}

export function triage(completed,save,{aborted=false,busy=false}={}) {
  protectRepairs(completed,aborted,busy)
  const owners=new Map()
  const paths=new Map()
  for (const {row,job} of completed) {
    const observed=observation(row,job.steps)
    paths.set(row,observed)
    const {key}=observed
    for (const prior of job.histories??[job.history]) {
      const priority=historyPriority(row,job,observed,prior)
      if (!priority) continue
      const current=owners.get(key)
      if (!current || current.priority<priority ||
          (current.priority===priority && current.state==='fixed' && prior.state==='open'))
        owners.set(key,{row,priority,state:prior.state})
    }
  }
  const historyError=persist(completed,paths,owners,save)
  const groups=new Map()
  const changes={new:0,ongoing:0,reopened:0,fixed:0,duplicate:0,untracked:0,inconsistent:0}

  for (const {row,job} of completed) {
    const {key,reason,commit}=paths.get(row)
    const owner=owners.get(key)?.row
    const duplicate=owner && owner!==row && paths.get(owner).commit?.record
    if (owner?.persistenceError) row.persistenceError=true
    if (commit?.record && commit.record.caseId!==row.id) row.historyCaseId=commit.record.caseId
    if (duplicate) row.duplicateOf=owner.id
    const change=duplicate?'duplicate':changeOf(row.status,commit?.record,commit?.previous)
    if (change) {
      row.change=change
      if (change==='fixed' && commit.fixedCaseIds) row.fixedCaseIds=commit.fixedCaseIds
      changes[change]+=row.fixedCaseIds?.length??1
    }
    if (row.inconsistent) changes.inconsistent++
    if (row.status!=='FAIL') continue
    const id=symptom(row,job.steps,reason)
    row.group=id
    if (!groups.has(id)) groups.set(id,{id,reason,diagnostic:row.diagnostic,count:0,devices:new Set(),
      example:{id:row.id,device:row.device,profile:row.profile,step:row.step}})
    const group=groups.get(id)
    group.count++
    group.devices.add(row.device)
  }
  const failureGroups=Array.from(groups.values(), g=>({...g,devices:g.devices.size}))
  failureGroups.sort((a,b)=>b.count-a.count)
  const recordedFailures=changes.new+changes.ongoing+changes.reopened
  return {changes,failureGroups,recordedFailures,historyError}
}

// Pi 摘要只传排障所需的固定字段。定位调整原文和详细时间线保留在本机。
export function issueSummary(row) {
  const {id,profile,device,step,status,reason,diagnostic,inconsistent,change,historyCaseId,duplicateOf,interruption,group,evidence,screen,expectedScreen,
    probeStatus,probeReason,replayStatus,repairs,suggestions,accessibility}=row
  const rules=accessibility && [...accessibility.violations,...accessibility.incomplete].slice(0,5).map(item=>item.id)
  return {id,profile,device,step,status,reason,diagnostic,inconsistent,change,historyCaseId,duplicateOf,interruption,group,evidence,screen,expectedScreen,
    persistenceError:row.persistenceError,lockCleanupError:row.lockCleanupError,sourceCaseId:row.sourceCaseId,
    probeStatus,probeReason,replayStatus,rules,repairs:repairs?.length,suggestions:suggestions?.length}
}
