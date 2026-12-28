import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { messages } from './messages.mjs'

const waitWord=new Int32Array(new SharedArrayBuffer(4))
const pause=ms=>Atomics.wait(waitWord,0,0,ms)

export class LockCleanupError extends Error {
  constructor(result) {
    super(messages.lockCleanup)
    this.result=result
  }
}

const finished=new Map()

// Windows 上目录刚释放或文件正被读取，下一次 mkdir / rename 可能短暂返回 EPERM。
// 多进程同时读取时占用可能超过最初 7 次尝试。退避上限 32 毫秒，累计计划等待不超过 255 毫秒。
// 只重试单个文件操作，绝不重做计数、整个写入回调或浏览器动作。
function retryBusy(operation) {
  for(let attempt=0;;attempt++) {
    try {return operation()}
    catch(e) {
      if (!['EPERM','EACCES','EBUSY'].includes(e.code) || attempt>=12) throw e
      pause(Math.min(2**attempt,32))
    }
  }
}

// 仅回收已退出的进程或明确结束的写入。不能按文件年龄抢占活跃写入方。
function releaseAbandoned(lock,expected,retiredOnly=false) {
  try {
    if (!lstatSync(lock).isDirectory()) return
    const names=readdirSync(lock)
    // 新锁始终带有标记，空目录只能来自未完成的旧写入或清理。
    if (!names.length) return retiredOnly?undefined:retryBusy(()=>rmdirSync(lock))
    const owner=names.length===1 && /^([1-9]\d{0,9})-[a-f0-9-]{36}(\.released)?$/.exec(names[0])
    if (!owner || (expected && names[0]!==expected && names[0]!==expected+'.released')) return
    const marker=lstatSync(join(lock,names[0]))
    if (!marker.isFile() || marker.size!==0) return
    if (!owner[2] && finished.get(lock)!==names[0]) {
      if (retiredOnly) return
      try {process.kill(Number(owner[1]),0);return}
      catch (e) {if (e.code!=='ESRCH') return}
    }
    retryBusy(()=>unlinkSync(join(lock,names[0])))
    finished.delete(lock)
    retryBusy(()=>rmdirSync(lock))
  } catch {
    // 持有者可能已经释放，仍由下一次原子创建决定归属。
  }
}

const stallLimit=4000
const queueLimit=12000
const ticketPattern=/^\.(\d{13})-([1-9]\d{0,9})-([a-f0-9-]{36})\.write\.lock$/

// 先确定最早的有效排队标记，避免大量等待者同时向 Windows 提交改名请求。
// 退出或已经超过排队上限的请求不挡路。最终互斥仍由原子改名保证。
function firstWaiting(dir,ticket) {
  const now=Date.now()
  let first=ticket
  for (const name of readdirSync(dir)) {
    if (name>=first || !name.endsWith('.write.lock')) continue
    const match=ticketPattern.exec(name)
    if (!match) continue
    try {process.kill(Number(match[2]),0)}
    catch(e) {
      if (e.code==='ESRCH') {
        releaseAbandoned(join(dir,name),match[2]+'-'+match[3])
        continue
      }
    }
    if (now-Number(match[1])>=queueLimit) continue
    first=name
  }
  return first
}

function acquire(dir,ticket,lock) {
  const pending=join(dir,ticket)
  const start=performance.now()
  let progress=start,check=start,cleanup=start,leader
  for (;;) {
    try {
      const held=lstatSync(lock,{throwIfNoEntry:false})
      const now=performance.now()
      // 持锁时只定期查看队列。只有前面的请求退出队列，才重新计算停滞时间。
      if (!held || now>=check) {
        const first=firstWaiting(dir,ticket)
        if (leader && first>leader) progress=now
        leader=first
        check=now+150
        if (first===ticket) {
          if (!held) {
            renameSync(pending,lock)
            return
          }
          releaseAbandoned(lock)
        } else if (!held && now>=cleanup) {
          // 前一申请可能未拿到锁就已失败。只处理明确结束的标记，保留正在准备的空目录。
          const [, ,pid,id]=ticketPattern.exec(first)
          releaseAbandoned(join(dir,first),pid+'-'+id,true)
          cleanup=now+150
        }
      }
    } catch (e) {
      // 即使两个标记同毫秒出现，改名失败的一方也必须继续等候。
      if (!['EEXIST','ENOTEMPTY','EPERM','EBUSY','EACCES'].includes(e.code)) throw e
    }
    const now=performance.now()
    if (now-progress>=stallLimit || now-start>=queueLimit) throw Error(messages.writeBusy)
    pause(leader===ticket?2:5)
  }
}

function release(location,token) {
  const marker=join(location,token)
  try {removeMarker(marker)}
  catch (e) {
    // 回调已结束。留下可识别的完成标记，允许下一位写入者清理，不能重做已提交的写入。
    try {retryBusy(()=>renameSync(marker,marker+'.released'))}
    catch {finished.set(location,token)}
    throw e
  }
  // 其他进程可能已接管空目录，绝不清空新持有者的目录。
  try {retryBusy(()=>rmdirSync(location))}
  catch (e) {if (!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code)) throw e}
}

// 只保护很短的同步读改写操作。先准备进程标记，再原子改名，避免空锁和归属不明的窗口。
export function withWriteLock(dir,write) {
  const token=process.pid+'-'+randomUUID()
  const lock=join(dir,'.write.lock')
  const ticket='.'+Date.now()+'-'+token+'.write.lock'
  const pending=join(dir,ticket)
  retryBusy(()=>mkdirSync(pending))
  let location=pending,completed=false,result
  try {
    writeFileSync(join(pending,token),'',{flag:'wx'})
    acquire(dir,ticket,lock)
    location=lock
    result=write()
    completed=true
    return result
  } finally {
    try {release(location,token)}
    catch {if (completed) throw new LockCleanupError(result)}
  }
}

export function removeMarker(file) {
  try {retryBusy(()=>unlinkSync(file))}
  catch(e) {if (e.code!=='ENOENT') throw e}
}

export function renameMarker(from,to) {
  retryBusy(()=>renameSync(from,to))
}

export function writeJSON(file,value,limit) {
  const temp=file+'.'+randomUUID()+'.tmp'
  const json=JSON.stringify(value,null,2)+'\n'
  if (limit!==undefined && Buffer.byteLength(json)>limit) throw Error('记录超过可读取大小，保留原文件')
  let written=false
  try {
    writeFileSync(temp,json,{flag:'wx'})
    written=true
    retryBusy(()=>renameSync(temp,file))
  } catch(e) {
    // 创建成功后，写入也可能只完成了一部分。独占创建冲突时不能删除已有文件。
    if (written || e.code!=='EEXIST') {
      try {retryBusy(()=>unlinkSync(temp))} catch {}
    }
    throw e
  }
}
