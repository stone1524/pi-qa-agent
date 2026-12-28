import {existsSync,writeFileSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {writeJSON} from '../auto/storage.mjs'

export function options(defaultWorkers,maxWorkers) {
  const spec={type:'string'}
  const {values:{workers=defaultWorkers,seconds,cycles,out}}=parseArgs({options:{workers:spec,seconds:spec,cycles:spec,out:spec}})
  const valid=(n,min,max)=>/^[1-9]\d*$/.test(n) && +n>=min && +n<=max
  if (!valid(workers,2,maxWorkers) || (cycles!==undefined && seconds!==undefined) ||
      (cycles!==undefined ? !valid(cycles,1,100000) : !valid(seconds??60,1,86400)))
    throw Error('参数范围为 --workers 2–'+maxWorkers+'，--seconds 1–86400 或 --cycles 1–100000')
  if (out!==undefined && (!out || existsSync(out))) throw Error('--out 需要新的报告路径')
  return {workers:+workers,seconds:cycles?undefined:Number(seconds??60),cycles:cycles?+cycles:undefined,out}
}

// 分桶后内存使用量仅与延迟范围有关，长测不会保留完整时间序列。
export function histogram() {
  const buckets=new Map()
  let count=0
  function add(ms) {
    ms=Math.ceil(ms)
    buckets.set(ms,(buckets.get(ms)??0)+1)
    count++
  }
  function summary() {
    const sorted=[...buckets].sort(([a],[b])=>a-b)
    function percentile(p) {
      let remaining=Math.ceil(count*p)
      for (const [ms,n] of sorted) if ((remaining-=n)<=0) return ms
    }
    return {p50:percentile(.5),p95:percentile(.95),p99:percentile(.99),max:percentile(1)}
  }
  return {add,summary}
}

// 先独占创建报告，每分钟更新。异常时保留最后一个完整轮次，绝不沿用成功状态。
export async function runStress({workers,out,seconds,cycles},run) {
  const controller=new AbortController()
  const stop=()=>controller.abort()
  let last={workers,requestedSeconds:seconds,requestedCycles:cycles,status:'RUNNING',cycles:0}
  if (out) writeFileSync(out,JSON.stringify(last)+'\n',{flag:'wx'})
  function publish(data) {
    if (out) writeJSON(out,data)
    console.log(JSON.stringify(data))
  }
  let next=60000
  const progress=data=>{
    last={...structuredClone(data),status:'RUNNING'}
    if (data.elapsedMs>=next) {
      publish(last)
      next=data.elapsedMs+60000
    }
  }
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  try {
    const result=await run({signal:controller.signal,progress})
    controller.signal.throwIfAborted()
    publish(result)
  } catch (error) {
    publish({...last,status:controller.signal.aborted?'ABORTED':'FAIL'})
    throw error
  } finally {
    process.off('SIGINT',stop)
    process.off('SIGTERM',stop)
  }
}
