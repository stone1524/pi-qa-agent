import {randomUUID} from 'node:crypto'
import {lstatSync,readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {removeMarker,renameMarker,writeJSON} from './storage.mjs'

const pathId=record=>record.pathFingerprint??record.fingerprint
const marker=/^\.verify-([1-9]\d{0,9})-[a-f0-9-]{36}(\.waiting)?\.json$/
const notice=/^\.verify-(untracked|exit)-[1-9]\d{0,9}-[a-f0-9-]{36}\.json$/
const scope=/^\.verify-[1-9]\d{0,9}-[a-f0-9-]{36}\.json\.(failed|missing)$/

function readPaths(file) {
  const info=lstatSync(file)
  if (!info.isFile() || info.size>2*1024*1024) return
  const paths=JSON.parse(readFileSync(file,'utf8'))
  if (Array.isArray(paths) && paths.every(id=>typeof id==='string' && /^[a-f0-9]{64}$/.test(id))) return paths
}

// 每个阶段只发布一次，Windows 上仍被并行读者打开的旧文件无需覆盖。
// 目录快照里还没有下一阶段时，继续沿用较宽的旧范围。改名通知仍可找到同一进程的范围。
function publishedPaths(cache,name,names) {
  const original=name.replace(/^\.verify-(?:untracked|exit)-/,'.verify-')
  for (const suffix of ['.missing','.failed']) {
    const phase=original+suffix
    if (names.has(phase)) return readPaths(join(cache,phase))
  }
  return readPaths(join(cache,name))
}

// 已退出的复验可能停在提交之前。保留原来的路径摘要，供所有同时在场的读者核对。
function retireExited(cache,name,match) {
  const pid=Number(match[1])
  if (pid===process.pid) return
  try {process.kill(pid,0);return}
  catch (e) {if (e.code!=='ESRCH') throw e}
  const file=join(cache,name)
  // 只等待别人提交的进程已经明确没有需要发布的失败。
  if (match[2]) {
    removeMarker(file)
    return
  }
  const result=name.replace('.verify-','.verify-exit-')
  try {
    if (!lstatSync(file).isFile()) throw Error('复验标记异常')
    renameMarker(file,join(cache,result))
  } catch (e) {
    // 另一个同时复验的读者也可能刚刚接管该通知。
    if (e.code!=='ENOENT') throw e
  }
  return result
}

function priorNotices(cache) {
  const prior=new Set()
  for (const name of readdirSync(cache)) {
    if (notice.test(name)) prior.add(name)
    const match=marker.exec(name)
    if (!match) continue
    try {
      const retired=retireExited(cache,name,match)
      if (retired) prior.add(retired)
    } catch {
      // 所有者尚不能确认，复验完成时再核对，不将其当作过期通知。
    }
  }
  return prior
}

function peers(cache,own,closing) {
  const waiting=new Set()
  const names=new Set(readdirSync(cache))
  for (const name of names) {
    const match=marker.exec(name)
    if (!match || match[2] || name===own) continue
    try {
      if (retireExited(cache,name,match)) continue
      const paths=publishedPaths(cache,name,names)
      if (!paths) return closing
      for (const id of paths) if (closing.has(id)) waiting.add(id)
    } catch (e) {
      // 标记随时可能正常消失。其他读错误没有提供足够的修复证据。
      if (e.code!=='ENOENT') return closing
    }
  }
  return waiting
}

// 进程退出和写入失败都可能没有新增次数可查。仅核对此次复验期间新增的通知。
function missed(cache,prior,closing) {
  const result=new Map()
  const names=new Set(readdirSync(cache))
  for (const name of names) {
    const match=notice.exec(name)
    if (!match || prior.has(name)) continue
    const paths=publishedPaths(cache,name,names)??closing
    for (const id of paths) if (closing.has(id) && (!result.has(id) || match[1]==='untracked'))
      result.set(id,'concurrent-'+match[1])
  }
  return result
}

// 仅公布未解决路径的摘要。探测完成前可能执行任何历史路径，计划明确后按前缀缩小范围。
function affected(open,jobs,confirmed=false) {
  if (!jobs) return new Set(open.map(pathId))
  const paths=new Set()
  if (!jobs.length || !open.length) return paths
  // 按环境及操作前缀建立索引，避免每条历史遍历整份复验计划。
  const root={children:new Map()}
  for (const {p,device,steps,screen} of jobs) {
    let node=root
    // 首个断言前，点击或输入等操作也可能因控件缺失而失败。拿到结果后再按实际停下的步骤收窄。
    const prefix=confirmed?steps:steps.slice(0,1)
    for (const part of [[p+'.'+device.name,screen],...prefix]) {
      const key=JSON.stringify(part)
      if (!node.children.has(key)) node.children.set(key,{children:new Map()})
      node=node.children.get(key)
      if (node.end) break
    }
    node.end=true
  }
  for (const h of open) {
    let node=root.children.get(JSON.stringify([h.profile,h.screen]))
    for (let i=0;node && !node.end && i<h.steps.length;i++) node=node.children.get(JSON.stringify(h.steps[i]))
    if (node?.end) paths.add(pathId(h))
  }
  return paths
}

function failedPaths(open,entries) {
  const stopped=entries.map(({job,row})=>({...job,steps:job.steps.slice(0,row.step)}))
  return affected(open,stopped,true)
}

// 快速通过可能先于并行任务的失败提交。短暂公布进行中的复验，不持有文件锁或额外执行控件操作。
export function beginVerification(cache,previous,jobs) {
  const open=previous.filter(r=>r.state==='open')
  const watching=affected(open,jobs)
  if (!watching.size) return
  const name='.verify-'+process.pid+'-'+randomUUID()+'.json'
  let file=join(cache,name)
  const waitingFile=file.replace(/\.json$/,'.waiting.json')
  const prior=priorNotices(cache)
  writeJSON(file,[...watching])
  let active=true,refined=false,failures=[]
  function release(untracked=false) {
    if (!active) return
    if (file===waitingFile) untracked=false
    // 同批部分提交成功时，已保存项由锁内历史核查。未保存项才需要额外通知。
    if (untracked && failures.length) {
      const missing=failures.filter(({row})=>!row.change || row.change==='untracked')
      if (missing.length!==failures.length) {
        const paths=failedPaths(open,missing)
        if (!paths.size) untracked=false
        else {
          // 磁盘仍不可写时，保留先前公布的所有失败路径，避免漏掉反证。
          try {writeJSON(file+'.missing',[...paths])} catch {}
        }
      }
    }
    // 复用已发布的失败路径。历史写入出错时不再要求能创建新文件。
    if (untracked) renameMarker(file,join(cache,name.replace('.verify-','.verify-untracked-')))
    else {
      removeMarker(file)
      if (refined) removeMarker(file+'.failed')
    }
    active=false
    const names=readdirSync(cache)
    if (!names.some(n=>marker.test(n)))
      for (const n of names) if (notice.test(n) || scope.test(n)) removeMarker(join(cache,n))
  }
  async function settle(completed,signal) {
    failures=completed.filter(e=>e.row.status==='FAIL')
    const pending=failedPaths(open,failures)
    const passes=completed.filter(({row,job})=>row.status==='PASS' && job.history && watching.has(pathId(job.history)))
    // 通过者只改名，不替换其他读者正在读取的文件。其他进程能跳过等待者，仍为它保留通知。
    const verify=passes.length && !signal?.aborted
    if (pending.size) {
      if (pending.size!==watching.size || [...pending].some(id=>!watching.has(id))) {
        writeJSON(file+'.failed',[...pending])
        refined=true
      }
    } else if (verify) {
      renameMarker(file,waitingFile)
      file=waitingFile
    } else release()
    if (!verify) return
    const closing=new Set(passes.map(e=>pathId(e.job.history)))
    const start=performance.now()
    let waiting=peers(cache,name,closing)
    while (waiting.size && !signal?.aborted && performance.now()-start<2000) {
      await delay(25)
      waiting=peers(cache,name,closing)
    }
    const unsaved=missed(cache,prior,closing)
    for (const {row,job} of passes) {
      const id=pathId(job.history)
      if (unsaved.has(id)) Object.assign(row,{status:'REVIEW',reason:unsaved.get(id)})
      else if (waiting.has(id)) Object.assign(row,{status:'REVIEW',reason:'verification-pending'})
    }
    if (!pending.size) release()
  }
  return {settle,release}
}
