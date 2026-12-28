import {workerData} from 'node:worker_threads'
import {recordResult} from '../auto/history.mjs'
import {withWriteLock} from '../auto/storage.mjs'

const {dir,input,iterations,barrier}=workerData
const state=new Int32Array(barrier)
Atomics.add(state,0,1)
Atomics.notify(state,0)
if (Atomics.wait(state,1,0,15000)==='timed-out') throw Error('并行写入未就绪')
if(workerData.holdMs) {
  withWriteLock(dir,()=>{
    Atomics.wait(state,1,1,workerData.holdMs)
    Atomics.add(state,2,1)
  })
} else if(workerData.queueTest) {
  withWriteLock(dir,()=>Atomics.compareExchange(state,2,0,1))
} else {
  for(let i=0;i<iterations;i++)recordResult(dir,input)
}
