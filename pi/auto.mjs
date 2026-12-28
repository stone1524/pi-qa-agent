import { writeFileSync } from 'node:fs'
import { campaign } from './auto/engine.mjs'

const [op, ref, third] = process.argv.slice(2)
const controller=new AbortController()
process.once('SIGINT',()=>controller.abort())
process.once('SIGTERM',()=>controller.abort())

try {
  const req=op==='--request'?JSON.parse(ref):{action:op,ref,...(third?op==='soak'?{durationSec:Number(third)}:{profile:third}:{})}
  if(req.action==='vision'&&op!=='--request')throw Error('请在专用 Pi 中手动调用 /qa vision')
  const result=await campaign(process.cwd(),req,controller.signal)
  if(result.status==='PASS' && process.env.QA_METRICS_FILE && result.checks!==undefined) {
    writeFileSync(process.env.QA_METRICS_FILE,JSON.stringify({
      checks:result.checks,passed:result.counts.PASS,failures:result.counts.FAIL,
      generated:result.generated,executed:result.executed,planned:result.planned,
      elapsed_ms:result.elapsedMs,discovery_ms:result.discoveryMs,replay_ms:result.replayMs,
      ...(result.coverage?{unattempted_actions:result.coverage.remaining,coverage_limited:Number(result.capped)}:{}),
      ...(result.states!==undefined?{states:result.states}:{}),
      ...(result.soak?{p95_ms:result.soak.p95Ms,iterations:result.soak.iterations}:{}),
      ...(result.ratio!==undefined?{changed_ratio:result.ratio}:{})
    }))
  }
  console.log(JSON.stringify(result))
  if(op!=='--request')process.exitCode=({FAIL:1,BLOCKED:2,REVIEW:3})[result.status]??0
} catch(e) {
  console.log(JSON.stringify({status:'BLOCKED',reason:/^[\u4e00-\u9fff]/.test(e.message)?e.message.slice(0,130):'启动失败，请检查参数和测试环境'}))
  if(op!=='--request')process.exitCode=2
}
