import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const digest = text => createHash('sha256').update(text).digest('hex')
const identifier = text => typeof text === 'string' && /^[a-zA-Z0-9][\w.-]{0,95}$/.test(text)
const reasonCode = text => typeof text === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(text) ? text : 'assertion'
const assertions = new Set(['layout','errors','expect','checkValue','nativeValid','focused','expanded','toggle','feedback'])
const locators = new Set(['click','expect','fill','press','checkValue','focused','nativeValid','toggle','expanded'])
const safeName = text => typeof text === 'string' && text.trim().length > 0 &&
  /^[\p{L}\p{M}\p{N} _.:/+()\-]{1,64}$/u.test(text) && !/(?:\d{7}|:\/\/|token|password|secret|密码|密钥)/i.test(text)

// 只接收探索器的操作子集。不能无损保存断言时跳过该用例，避免重放时放松期望。
function cleanStep(step) {
  if (!step || typeof step !== 'object') return null
  const {action} = step
  if (action === 'tree' || action === 'errors' || action === 'feedback') return {action}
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
  if (['fill','checkValue'].includes(action)) {
    if (!['QA Sample','QA 42'].includes(step.value)) return null
    out.value = step.value
  }
  if (action === 'press') {
    if (!['Enter','Space','Tab'].includes(step.key)) return null
    out.key = step.key
  }
  if (action === 'toggle' || action === 'expanded' || (action === 'nativeValid' && step.valid !== undefined)) {
    const field = action === 'toggle' ? 'checked' : action === 'expanded' ? 'expanded' : 'valid'
    if (typeof step[field] !== 'boolean') return null
    out[field] = step[field]
  }
  return out
}

function normalize({targetId, caseId, profile = 'novice', steps}) {
  if (![targetId,caseId,profile].every(identifier) || !Array.isArray(steps) || !steps.length || steps.length > 40)
    return null
  const safe = Array.from(steps, cleanStep)
  if (safe.some(s => !s) || !safe.some(s => assertions.has(s.action))) return null
  const fingerprint = digest(JSON.stringify([targetId,profile,safe]))
  return {targetId, caseId, profile, steps:safe, fingerprint}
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

function load(file, targetId, fingerprint) {
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 65536) throw Error()
    const data = JSON.parse(readFileSync(file, 'utf8'))
    const base = normalize(data)
    const {state, failures, firstSeen, lastSeen, fixedAt, reopens} = data
    const when = v => typeof v === 'string' && new Date(v).toISOString() === v
    if (base?.targetId !== targetId || base.fingerprint !== fingerprint ||
        !['open','fixed'].includes(state) || !Number.isSafeInteger(failures) || failures < 1 ||
        !Number.isSafeInteger(reopens) || reopens < 0 || !when(firstSeen) || !when(lastSeen) ||
        (state === 'fixed' ? !when(fixedAt) : fixedAt !== null)) throw Error()
    return {...base, state, failures, reopens, reason:reasonCode(data.reason), firstSeen, lastSeen, fixedAt}
  } catch {
    throw Error('缺陷记录损坏或步骤已变化，已阻止重放')
  }
}

export function readHistory(dir, targetId) {
  const path = folder(dir, targetId, false)
  if (!path) return []
  return readdirSync(path).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
    .map(name => load(join(path,name),targetId,name.slice(0,-5)))
    .sort((a,b) => b.lastSeen.localeCompare(a.lastSeen) || a.fingerprint.localeCompare(b.fingerprint))
}

// 一条指纹对应一个原子替换的 JSON。调用方按目标串行写入，初次通过和环境阻塞不创建缺陷。
export function recordResult(dir, result) {
  if (!['PASS','FAIL'].includes(result?.status)) return null
  const base = normalize(result)
  if (!base) return null
  const failed = result.status === 'FAIL'
  const path = folder(dir, base.targetId, failed)
  if (!path) return null
  const file = join(path, base.fingerprint + '.json')
  const old = existsSync(file) ? load(file,base.targetId,base.fingerprint) : null
  if (!failed && !old) return null
  const now = new Date().toISOString()
  const record = {
    ...base, caseId:old?.caseId ?? base.caseId, state:failed ? 'open' : 'fixed',
    failures:(old?.failures ?? 0) + Number(failed),
    reopens:(old?.reopens ?? 0) + Number(failed && old?.state === 'fixed'),
    reason:failed ? reasonCode(result.reason) : old.reason,
    firstSeen:old?.firstSeen ?? now, lastSeen:now, fixedAt:failed ? null : old.fixedAt ?? now
  }
  const temp = join(path, randomUUID() + '.tmp')
  writeFileSync(temp, JSON.stringify(record, null, 2) + '\n', {flag:'wx'})
  renameSync(temp, file)
  return record
}
