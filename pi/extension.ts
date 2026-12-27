import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { registerAuto, autoHelp } from './auto/pi-tool.ts'

const run = promisify(execFile)
const entry = fileURLToPath(new URL('./bridge.mjs', import.meta.url))
const help = autoHelp + '  ·  /qa demo  ·  /qa list  ·  /qa observe 用例ID  ·  /qa run 用例ID  ·  /qa plan ci  ·  /qa suite ci'

export default function (pi: ExtensionAPI) {
  let busy = false
  const runAuto = registerAuto(pi, value => {
    if(value && busy) throw Error('请等待当前任务结束。')
    busy=value
  })
  async function dispatch(cwd: string, action: string, arg = '', signal?: AbortSignal) {
    if (busy) throw Error('请先等待当前测试结束，避免干扰测量或操作两个界面。')
    if (!['demo','list','observe','run','plan','suite'].includes(action)) throw Error(help)
    if (['run','observe'].includes(action) && !/^[A-Za-z0-9][\w-]{0,62}$/.test(arg)) throw Error(help)
    if (['plan','suite'].includes(action) && arg && !['smoke','ci','release'].includes(arg)) throw Error(help)
    busy = true
    try {
      const env = { ...process.env }
      delete env.QA_METRICS_FILE
      const {stdout} = await run(process.execPath, [entry, action, arg], {
        cwd, env, signal, windowsHide: true, maxBuffer: 2 * 1024 * 1024
      })
      return JSON.parse(stdout.trim().split(/\r?\n/).at(-1)!)
    } catch {
      throw Error('测试执行中断，请检查 Node、依赖或本地测试环境。')
    } finally { busy = false }
  }

  pi.registerTool({
    name: 'qa_ui',
    label: '界面测试',
    description: 'list 列出当前项目的命名用例，observe 只读取指定目标的初始控件树概要及显式允许共享的文字，run 按 ID 运行已授权的用例，demo 执行内置离线网页示例。仅按用户指定范围执行。',
    parameters: Type.Object({
      action: Type.String({enum: ['list','observe','run','demo']}),
      id: Type.Optional(Type.String({description: 'run 或 observe 时填写用例 ID'}))
    }),
    async execute(_callId, p, signal, _update, ctx) {
      if (!['list','observe','run','demo'].includes(p.action)) throw Error(help)
      const data = await dispatch(ctx.cwd, p.action, p.id, signal)
      return {content: [{type:'text', text: JSON.stringify(data)}], details: data}
    }
  })

  pi.registerTool({
    name: 'qa_gate',
    label: '质量检查',
    description: 'plan 预览项目检查。suite 执行已审查和授权的 qa.config.json 项目命令，包括功能、安全、易用性、性能和发布验收。先核对计划再运行。',
    parameters: Type.Object({
      action: Type.String({enum:['plan','suite']}),
      level: Type.String({enum:['smoke','ci','release']})
    }),
    async execute(_callId, p, signal, _update, ctx) {
      if (!['plan','suite'].includes(p.action)) throw Error(help)
      const data = await dispatch(ctx.cwd, p.action, p.level, signal)
      return {content: [{type:'text', text: JSON.stringify(data)}], details: data}
    }
  })

  pi.registerCommand('qa', {
    description: '直接执行自动化测试，无需向模型发送请求。' + help,
    handler: async (text, ctx) => {
      const [action,arg,extra,rest] = text.trim().split(/\s+/)
      if (action === 'tools') return ctx.ui.notify(pi.getActiveTools().join(', '), 'info')
      if (!action || rest) return ctx.ui.notify(help, 'info')
      try {
        if (await runAuto(action,arg,extra,ctx)) return
        if (extra) return ctx.ui.notify(help, 'info')
        const data = await dispatch(ctx.cwd, action, arg)
        if (action === 'observe' && !data.status) return ctx.ui.notify(JSON.stringify(data), 'info')
        const status = data.status ?? ''
        const rows = data.steps ?? data.checks
        const detail = rows ? rows.map((r:any) =>
          (r.action || r.id) + ' ' + (r.status || (r.selected ? r.type : 'NOT_RUN'))).join(' · ') : ''
        const msg = [status, data.cases?.join('、') || (action === 'list' ? '当前项目无界面用例' : ''),
          detail, data.reason, data.file].filter(Boolean).join('\n')
        ctx.ui.notify(msg, status === 'FAIL' || status === 'BLOCKED' ? 'error' : status === 'REVIEW' ? 'warning' : 'info')
      } catch (e) { ctx.ui.notify((e as Error).message, 'error') }
    }
  })
}
