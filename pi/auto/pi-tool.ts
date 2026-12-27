import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { sendReview } from './review.mjs'

const run = promisify(execFile)
const entry = fileURLToPath(new URL('../auto.mjs', import.meta.url))
const actions = ['scan','explore','replay','matrix','soak','record','compare','history','regress']
export const autoHelp = '/qa explore demo  ·  /qa explore 本机网址  ·  /qa matrix 目标  ·  /qa replay 目标  ·  /qa soak 目标 秒数  ·  /qa record|compare|history|regress|vision 目标'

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
    description:'在用户指定的隔离测试目标上自行发现控件、规划操作、生成用例并独立回放。无需预写用例。scan 读取候选，explore 按 prefer 优先探索，matrix 多设备复验，replay 重放，regress 验证历史缺陷。仅用户主动要求时使用 record 和 compare 保存视觉证据或 soak 发起长测。',
    parameters:Type.Object({
      action:Type.String({enum:actions}),
      ref:Type.String({description:'用户提供的本机测试网址、qa-targets 中的目标名，或内置示例 demo'}),
      profile:Type.Optional(Type.String({enum:['novice','keyboard','expert','mobile']})),
      maxCases:Type.Optional(Type.Integer({minimum:2,maximum:30})),
      maxDepth:Type.Optional(Type.Integer({minimum:1,maximum:5})),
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
    else if(data.candidates||Array.isArray(data.history)) ctx.ui.notify(JSON.stringify(data),'info')
    else {
      const msg=[data.status,data.reason,data.generated!=null?'生成 '+data.generated+' 条用例':'',
        data.checks?'执行 '+data.checks+' 项，通过 '+data.counts.PASS+' 项':'',
        data.soak?'长测 '+data.soak.iterations+' 轮，P95 '+data.soak.p95Ms+' ms':'',
        data.file].filter(Boolean).join('\n')
      ctx.ui.notify(msg,['BLOCKED','FAIL'].includes(data.status)?'error':data.status==='REVIEW'?'warning':'info')
    }
    return true
  }
}
