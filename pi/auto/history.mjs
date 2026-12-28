import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { withWriteLock, writeJSON } from './storage.mjs'
import { assertions, controlAssertions, identity, samples, stateFields } from './steps.mjs'

const digest = text => createHash('sha256').update(text).digest('hex')
const identifier = text => typeof text === 'string' && /^[a-zA-Z0-9][\w.-]{0,95}$/.test(text)
function reasonCode(text) {
  if (typeof text!=='string') return 'assertion'
  if (text.startsWith('failed-') && controlAssertions.has(text.slice(7))) return text
  return /^[a-z][a-z0-9_-]{0,47}$/.test(text)?text:'assertion'
}
const validFailureKey = value => typeof value==='string' && /^[a-f0-9]{16}$/.test(value)
const validStep = (step,steps) => Number.isInteger(step) && step>0 && step<=steps.length
const maxRecordSize=65536
const recordName = name => /^[a-f0-9]{64}\.json$/.test(name)
const locators = new Set(['click','fill','empty','press','choose',...controlAssertions])
const safeName = text => typeof text === 'string' && text.trim().length > 0 &&
  /^[\p{L}\p{M}\p{N} _.:/+()\-]{1,64}$/u.test(text) && !/(?:\d{7}|:\/\/|token|password|secret|密码|密钥)/i.test(text)

// 只接收探索器的操作子集。不能无损保存断言时跳过该用例，避免重放时放松期望。
function cleanStep(step) {
  if (!step || typeof step !== 'object') return null
  const {action} = step
  if (['tree','errors','feedback','accessibility'].includes(action)) return {action}
  if (action === 'layout') {
    if (step.tolerance === undefined) return {action}
    return Number.isSafeInteger(step.tolerance) && step.tolerance >= 0 ? {action,tolerance:step.tolerance} : null
  }
  if (!locators.has(action)) return null
  const out = {action}
  if (step.id !== undefined) {
    if (!safeName(step.id) || step.role !== undefined || step.name !== undefined) return null
    out.id = step.id
  } else {
    if (!identifier(step.role) || !safeName(step.name)) return null
    out.role = step.role
    out.name = step.name
  }
  if (action === 'expect' && step.text !== undefined) return null
  if (action === 'choose' || action === 'checkChoice') {
    if (typeof step.option !== 'string' || !/^[a-f0-9]{16}$/.test(step.option)) return null
    out.option = step.option
  }
  if (['fill','checkValue'].includes(action)) {
    if (!samples.includes(step.value)) return null
    out.value = step.value
  }
  if (action === 'press') {
    if (!['Enter','Space','Tab'].includes(step.key)) return null
    out.key = step.key
  }
  if (stateFields.has(action) || (action === 'nativeValid' && step.valid !== undefined)) {
    const field = stateFields.get(action) ?? 'valid'
    if (typeof step[field] !== 'boolean') return null
    out[field] = step[field]
  }
  if (step.identity !== undefined) {
    if (!out.id || typeof step.identity !== 'string' || !/^[a-f0-9]{16}$/.test(step.identity)) return null
    out.identity = step.identity
  }
  return out
}

// 保留 ID 与角色、名称的联合摘要，历史重放无须复制备用定位器原文。
function identifiedSteps({steps,hints}) {
  if (!hints) return steps
  return steps.map((s,i)=>{
    const h=hints[i]
    return s?.id && h?.role && typeof h.name==='string' ? {...s,identity:identity(h)} : s
  })
}

// 计划去重和持久化采用同样的字段顺序。无法无损保存的步骤仍交由执行器和入库校验处理。
export function historySteps(item) {
  return Array.from(identifiedSteps(item),step=>cleanStep(step)??step)
}

function normalize({targetId, caseId, profile = 'novice', steps, hints, screen}) {
  if (![targetId,caseId,profile].every(identifier) || !Array.isArray(steps) || !steps.length || steps.length > 40)
    return null
  const safe = Array.from(identifiedSteps({steps,hints}), cleanStep)
  if (safe.some(s => !s) || !safe.some(s => assertions.has(s.action))) return null
  const fields=[targetId,profile,safe]
  if (screen!==undefined) {
    if (!screen || ![screen.width,screen.height].every(n=>Number.isInteger(n) && n>=240 && n<=3000) ||
        typeof screen.touch!=='boolean' || !['chrome','msedge','chromium'].includes(screen.channel)) return null
    const {width,height,touch,channel}=screen
    screen={width,height,touch,channel}
    fields.push(screen)
  }
  // 旧记录没有视口信息，仍使用原指纹和原设备名复验。
  const fingerprint = digest(JSON.stringify(fields))
  return {targetId, caseId, profile, steps:safe, fingerprint,...(screen?{screen}:{})}
}

function folder(dir, targetId, create) {
  if (!identifier(targetId)) throw Error('缺陷库目标标识不合法')
  const base = resolve(dir)
  const path = join(base, 'defects-' + digest(targetId).slice(0, 24))
  for (const name of [base,path]) {
    if (create) mkdirSync(name, {recursive:true})
    if (!existsSync(name)) return null
    const stat = lstatSync(name)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('缺陷库须使用普通目录')
  }
  return path
}

function details(data,steps) {
  const {state,failures,reopens,firstSeen,lastSeen,fixedAt,failedStep,failureKey}=data
  const when=v=>typeof v==='string' && new Date(v).toISOString()===v
  if (!['open','fixed'].includes(state) || !Number.isSafeInteger(failures) || failures<1 ||
      !Number.isSafeInteger(reopens) || reopens<0 || !when(firstSeen) || !when(lastSeen) ||
      (state==='fixed' ? !when(fixedAt) : fixedAt!==null) ||
      (failedStep!==undefined && !validStep(failedStep,steps)) ||
      (failureKey!==undefined && (!validFailureKey(failureKey) || !failedStep))) throw Error()
  return {state,failures,reopens,reason:reasonCode(data.reason),firstSeen,lastSeen,fixedAt,
    ...(failedStep!==undefined?{failedStep}:{}),...(failureKey?{failureKey}:{})}
}

// 主记录沿用旧路径指纹。附加记录只保存独立失败的状态，复验步骤仍共用同一份。
function observationId(steps,step,key) {
  // 输入和选项可能有多个可比较的错误状态，不能让后一个状态覆盖前一个。
  return ['checkValue','checkChoice'].includes(steps[step-1]?.action) && validFailureKey(key)?step+'#'+key:String(step)
}

function additional(base,step,key) {
  const fingerprint=digest(base.fingerprint+'#'+observationId(base.steps,step,key))
  return {...base,pathFingerprint:base.fingerprint,fingerprint,caseId:'step-'+fingerprint.slice(0,16)}
}

// 快照只在本进程关联到文件版本，文件属性不写入历史或报告。所有提交都原子替换文件。
const fileVersions=new WeakMap()
const versionFields=['dev','ino','size','mtimeNs','ctimeNs','birthtimeNs']

function unchanged(file,known,snapshot) {
  const saved=known && fileVersions.get(known)
  if (!saved || !saved.records.every(r=>snapshot.records.get(r.fingerprint)===r)) return false
  const current=lstatSync(file,{bigint:true})
  return current.isFile() && versionFields.every(k=>current[k]===saved.stat[k])
}

function load(file,targetId,fingerprint,remember=false) {
  try {
    const stat=lstatSync(file,{bigint:true})
    if (!stat.isFile() || stat.size>maxRecordSize) throw Error()
    const data=JSON.parse(readFileSync(file,'utf8'))
    const base=normalize(data)
    if (base?.targetId!==targetId || base.fingerprint!==fingerprint) throw Error()
    const records=[{...base,...details(data,base.steps)}]
    const extra=data.otherFailures
    if (extra!==undefined) {
      if (!Array.isArray(extra) || !extra.length || !data.failedStep) throw Error()
      const seen=new Set([observationId(base.steps,data.failedStep,data.failureKey)])
      for (const entry of extra) {
        const state=details(entry,base.steps)
        const step=state.failedStep
        const id=observationId(base.steps,step,state.failureKey)
        if (!step || seen.has(id)) throw Error()
        seen.add(id)
        const key=additional(base,step,state.failureKey)
        if (key.fingerprint!==entry.fingerprint) throw Error()
        records.push({...key,...state})
      }
    }
    if (remember && stat.ino>0n && stat.dev>0n) fileVersions.set(records[0],{stat,records})
    return records
  } catch {
    throw Error('缺陷记录损坏或步骤已变化，已阻止重放')
  }
}

function store(file,records) {
  const [first,...others]=records
  const otherFailures=others.map(r=>({fingerprint:r.fingerprint,...details(r,r.steps)}))
  writeJSON(file,others.length?{...first,otherFailures}:first,maxRecordSize)
}

export function readHistory(dir, targetId) {
  const path = folder(dir, targetId, false)
  if (!path) return []
  return readdirSync(path).filter(recordName)
    .flatMap(name => load(join(path,name),targetId,name.slice(0,-5),true))
    .sort((a,b) => b.lastSeen.localeCompare(a.lastSeen) || a.fingerprint.localeCompare(b.fingerprint))
}

// 两种证据分开保存。启动时的历史用于判断过时的通过，本轮结果用于避免覆盖其他路径的判断。
export function historySnapshot(previous,completed) {
  const records=new Map(previous.map(item=>[item.fingerprint,item]))
  const scheduled=new Map()
  for (const {job,row} of completed) if (job.history) scheduled.set(job.history.pathFingerprint??job.history.fingerprint,row)
  return {records,scheduled}
}

// 旧路径本轮未执行，或在能核实该步前已受阻，才允许其他用例的相同失败关联它。
function canAssociate(row,step) {
  if (!row) return true
  if (row.status==='REVIEW' && row.conflictingSteps?.includes(step)) return true
  if (row.status!=='BLOCKED' || row.reason==='aborted' || row.repairs?.length || row.probeRepairs) return false
  return [row.probeTimeline,row.timeline].every(events=>!events?.[step-1] || events[step-1].status==='BLOCKED')
}

// 仅凭指纹可确定步骤、环境和画像不变。失败步号、诊断摘要和状态必须在锁内重新读取。
function uniqueFailure(path,base,result,{records,scheduled}) {
  if (!base.screen || !validStep(result.step,base.steps) || !validFailureKey(result.failureKey)) return
  const prefix=item=>JSON.stringify([item.profile,item.screen,item.steps.slice(0,result.step)])
  const expected=prefix(base)
  let match
  for (const name of readdirSync(path)) {
    if (!recordName(name)) continue
    const id=name.slice(0,-5)
    if (id===base.fingerprint || !canAssociate(scheduled.get(id),result.step)) continue
    const known=records.get(id)
    if (known && prefix(known)!==expected) continue
    const file=join(path,name)
    const current=load(file,base.targetId,id)
    const index=current.findIndex(h=>h.failureKey===result.failureKey && h.failedStep===result.step &&
      h.reason===result.reason && prefix(h)===expected)
    if (index<0) continue
    if (match) return // 归属不唯一，不任选一条。
    match={file,current,index}
  }
  return match
}

function changed(old,snapshot) {
  const original=snapshot.records.get(old.fingerprint)
  return !original || original.failures!==old.failures || original.firstSeen!==old.firstSeen
}

// 不足以合并的两份证据仍可能相互矛盾。等待者退出后，在同一写锁内核对其他路径的新增失败。
function contraryFailure(file,base,snapshot) {
  if (!base.screen) return false
  const scope=h=>JSON.stringify([h.profile,h.screen,h.steps[0]])
  const expected=scope(base)
  const path=dirname(file)
  for (const name of readdirSync(path)) {
    if (!recordName(name)) continue
    const id=name.slice(0,-5)
    if (id===base.fingerprint) continue
    const known=snapshot.records.get(id)
    if (known && scope(known)!==expected) continue
    // 只跳过完整快照里原文件仍未变的旁支。新文件、标识不可用或任一属性变化均重读。
    const other=join(path,name)
    if (unchanged(other,known,snapshot)) continue
    for (const item of load(other,base.targetId,id)) {
      const step=item.failedStep
      if (item.state==='open' && validStep(step,base.steps) && changed(item,snapshot) && scope(item)===expected &&
          JSON.stringify(item.steps.slice(0,step))===JSON.stringify(base.steps.slice(0,step))) return true
    }
  }
  return false
}

// 完整通过共享一个写入边界。任一未解决断言在执行期间有了新证据，整条路径留待独立复验。
function closeVerified(file,current,snapshot) {
  if (!current.length) return null
  const open=current.filter(r=>r.state==='open')
  if (!open.length) return {record:current[0],previous:current[0]}
  if (snapshot && (open.some(old=>changed(old,snapshot)) || contraryFailure(file,current[0],snapshot)))
    return {conflict:true}
  const now=new Date().toISOString()
  const updated=current.map(r=>r.state==='fixed'?r:{...r,state:'fixed',fixedAt:now,lastSeen:now})
  store(file,updated)
  return {record:updated[current.indexOf(open[0])],previous:open[0],fixedCaseIds:open.map(r=>r.caseId)}
}

// 遇到不同的断言要分别跟踪。旧版没有步号或首次仅因控件缺失而停下，仍可沿用该路径。
function failedIndex(current,step,key,canAdvance=false) {
  const exact=current.findIndex(r=>r.failedStep===step &&
    observationId(r.steps,step,r.failureKey)===observationId(r.steps,step,key))
  if (exact!==-1 || current.length!==1) return exact
  const [prior]=current
  if (!prior.failedStep || !validStep(step,prior.steps)) return 0
  const operation=prior.steps[prior.failedStep-1], check=prior.steps[step-1]
  if (canAdvance && prior.state==='open' && step===prior.failedStep+1 && !assertions.has(operation.action) &&
      controlAssertions.has(check.action) && ['id','identity','role','name'].every(k=>operation[k]===check[k])) return 0
  return -1
}

function register(file,current,index,base,result,snapshot) {
  const old=current[index]??null
  const step=result.step??result.failedStep
  if (!old && current.length && !validStep(step,base.steps)) return null
  const primary=index===0 || !current.length
  const key=primary?{...base,caseId:old?.caseId??base.caseId}:additional(base,step,result.failureKey)
  const now=new Date().toISOString()
  const record={...key,...details({state:'open',failures:(old?.failures??0)+1,
    reopens:(old?.reopens??0)+Number(old?.state==='fixed'),reason:result.reason,
    failedStep:validStep(step,base.steps)?step:undefined,
    failureKey:validStep(step,base.steps) && validFailureKey(result.failureKey)?result.failureKey:undefined,
    firstSeen:old?.firstSeen??now,lastSeen:now,fixedAt:null},base.steps)}
  current[old?index:current.length]=record
  store(file,current)
  const id=current[0].fingerprint
  if (snapshot && !snapshot.scheduled.has(id)) snapshot.scheduled.set(id,result)
  return {record,previous:old}
}

// 即使计划生成时没有历史，拆出的初探失败在提交前也可能已经由另一任务登记到来源路径。
function updatedSource(path,base,result) {
  if (!result.sourceSteps || result.step!==base.steps.length) return
  const source=normalize({...result,steps:result.sourceSteps})
  if (!source || JSON.stringify(source.steps.slice(0,result.step))!==JSON.stringify(base.steps)) return
  const file=join(path,source.fingerprint+'.json')
  if (!existsSync(file)) return
  const current=load(file,source.targetId,source.fingerprint)
  const index=failedIndex(current,result.step,result.failureKey)
  if (index>=0 && current[index].failedStep===result.step && current[index].reason===result.reason)
    return {file,current,index}
}

// 先拿到目标锁，再确定归属和实际前态。不同断言共享原子文件，不重复执行浏览器动作。
export function commitResult(dir,result,snapshot) {
  if (!['PASS','FAIL'].includes(result?.status)) return null
  const base=normalize(result)
  if (!base) return null
  const failed=result.status==='FAIL'
  const path=folder(dir,base.targetId,failed)
  if (!path) return null
  const file=join(path,base.fingerprint+'.json')
  if (!failed && !existsSync(file)) return null
  return withWriteLock(path,()=>{
    const current=existsSync(file)?load(file,base.targetId,base.fingerprint):[]
    if (!failed) return closeVerified(file,current,snapshot)
    // 替代控件的身份无法证明原控件有缺陷。保留执行失败，不修改原控件的历史。
    if (current.length && result.diagnostic==='identity-changed') return null
    const step=result.step??result.failedStep
    // 初探或其他进程刚复现了原操作的失败，不能把它的次数转交给后续断言。
    const first=current[0]
    const canAdvance=first && first.failedStep!==result.confirmedProbeStep && (!snapshot || !changed(first,snapshot))
    const index=failedIndex(current,step,result.failureKey,canAdvance)
    if (index===-1 && snapshot) {
      const match=updatedSource(path,base,result)??uniqueFailure(path,base,result,snapshot)
      if (match) return register(match.file,match.current,match.index,normalize(match.current[0]),result,snapshot)
    }
    return register(file,current,index,base,result,snapshot)
  })
}

export function recordResult(dir,result) {
  return commitResult(dir,result)?.record??null
}
