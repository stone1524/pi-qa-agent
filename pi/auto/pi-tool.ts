import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { sendReview } from './review.mjs'
import { formatSummary } from './report.mjs'

const run = promisify(execFile)
const entry = fileURLToPath(new URL('../auto.mjs', import.meta.url))
const actions = ['scan','explore','replay','matrix','soak','record','compare','history','regress','retest','a11y']
export const autoHelp = '/qa scan 目标  ·  /qa explore demo  ·  /qa explore 本机网址  ·  /qa matrix 目标  ·  /qa replay 目标  ·  /qa a11y 目标  ·  /qa soak 目标 秒数  ·  /qa record|compare|history|retest|regress|vision 目标'

export function registerAuto(pi: ExtensionAPI, lock: (busy: boolean)=>void) {
  async function auto(cwd: string, request: any, signal?: AbortSignal) {
    if(!request.ref || request.ref.length>1500) throw Error(autoHelp)
    lock(true)
    try {
      const env={...process.env}
      delete env.QA_METRICS_FILE
      const {stdout}=await run(process.execPath,[entry,'--request',JSON.stringify(request)],{
        cwd, env, signal, windowsHide:true, maxBuffer:12*1024*1024
      })
      return JSON.parse(stdout.trim().split(/\r?\n/).at(-1)!)
    } catch {throw Error('探索被中断，请核对运行环境和本地输出。')}
    finally {lock(false)}
  }
  pi.registerTool({
    name:'qa_auto',label:'自主探索与回归',
    description:'在指定的本机测试目标上自行发现控件、生成用例并独立回放。scan 读取候选，explore 按 prefer 优先探索，matrix 多设备复验，replay 重放套件，retest 只复验未解决的缺陷，regress 复验全部历史缺陷。仅用户主动要求时使用 record 和 compare 保存视觉证据或 soak 发起长测。',
    parameters:Type.Object({
      action:Type.String({enum:actions}),
      ref:Type.String({description:'用户提供的本机测试网址、qa-targets 中的目标名，或内置示例 demo'}),
      profile:Type.Optional(Type.String({enum:['novice','keyboard','expert','mobile']})),
      maxCases:Type.Optional(Type.Integer({minimum:2,maximum:30})),
      maxDepth:Type.Optional(Type.Integer({minimum:1,maximum:5})),
      accessibility:Type.Optional(Type.Boolean({description:'a11y 单独扫描网页首屏。explore 或 matrix 设 true 时，在生成用例末尾追加无障碍断言，默认关闭'})),
      waitMs:Type.Optional(Type.Integer({minimum:100,maximum:5000,description:'等待首屏控件和单个异步结果的毫秒数，默认 850'})),
      replayConcurrency:Type.Optional(Type.Integer({minimum:1,maximum:4,description:'网页同设备并发重放上限，默认 1。仅在用户确认后端可并行时增加'})),
      prefer:Type.Optional(Type.Array(Type.String(),{maxItems:20})),
      durationSec:Type.Optional(Type.Integer({minimum:1,maximum:2678400}))
    }),
    async execute(_call,p,signal,_update,ctx) {
      if(!actions.includes(p.action)) throw Error(autoHelp)
      const result=await auto(ctx.cwd,p,signal)
      return {content:[{type:'text',text:JSON.stringify(result)}],details:result}
    }
  })
  return async (action:string,ref:string,extra:string,ctx:any) => {
    if(action!=='vision' && !actions.includes(action)) return false
    const option=extra?(action==='soak'?{durationSec:Number(extra)}:{profile:extra}):{}
    const data=await auto(ctx.cwd,{action,ref,...option})
    if(action==='vision' && data.png) sendReview(pi,ctx,data.png,{kind:data.kind})
    else {
      const warn=data.status==='REVIEW'||data.capped
      ctx.ui.notify(formatSummary(data),['BLOCKED','FAIL'].includes(data.status)?'error':warn?'warning':'info')
    }
    return true
  }
}
