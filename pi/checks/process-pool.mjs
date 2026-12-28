import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'

export function serve(handle) {
  process.on('message',async message=>{
    try {process.send(await handle(message))}
    catch (e) {process.send({error:e.stack??String(e)})}
  })
  process.send({ready:true})
}

export function request(child,message) {
  return new Promise((resolve,reject)=>{
    const finish=(err,response)=>{
      clearTimeout(timer)
      child.off('message',received).off('error',failed).off('exit',exited)
      if (err) reject(err)
      else resolve(response)
    }
    const failed=e=>finish(e)
    const exited=code=>failed(Error('子进程提前结束 '+code))
    const received=data=>data.error?failed(Error(data.error)):finish(null,data)
    const timer=setTimeout(()=>failed(Error('子进程等待超时')),60000)
    child.once('message',received).once('error',failed).once('exit',exited)
    if (message) child.send(message,e=>{if (e) failed(e)})
  })
}

// 一个进程同时只接收一次请求。所有子进程退出后，才清理本次创建的临时目录。
export async function withWorkers(script,config,context,exercise) {
  const base=resolve(tmpdir())
  const root=mkdtempSync(join(base,'pi-qa-stress-'))
  const pool=[]
  try {
    const ready=Array.from({length:config.workers},()=>{
      const child=fork(script,['--worker'],{windowsHide:true,execArgv:[]})
      pool.push(child)
      return request(child)
    })
    assert.ok((await Promise.all(ready)).every(r=>r.ready))
    return await exercise(pool,root,config,context)
  } finally {
    await Promise.all(pool.map(child=>new Promise(resolve=>{
      if (child.exitCode!==null || child.signalCode!==null || !child.pid) return resolve()
      child.once('exit',resolve)
      child.kill()
    })))
    assert.equal(dirname(resolve(root)),base)
    rmSync(root,{recursive:true,force:true,maxRetries:5})
  }
}
