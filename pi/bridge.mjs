import { readPlan } from '../lib/config.mjs'
import { runPlan } from '../lib/execute.mjs'
import { saveReport } from '../lib/report.mjs'
import { listCases, observe, runCase } from './ui.mjs'
import { join } from 'node:path'

const root = process.cwd()
const [cmd, arg] = process.argv.slice(2)
let result
try {
  if (cmd === 'list') result = { cases: listCases(root) }
  else if (cmd === 'observe') result = await observe(root, arg)
  else if (cmd === 'run' || cmd === 'demo') {
    const { reason, ...report } = await runCase(root, arg, cmd === 'demo')
    result = { ...report, file: report.file.replace(/ui-result\.json$/, 'report.html') }
    if (reason) result.reason = '环境或适配器异常，详见本地报告'
  } else if (cmd === 'suite' || cmd === 'plan') {
    const plan = readPlan(root, arg || 'ci')
    if (cmd === 'plan') {
      result = { level: plan.level, checks: plan.checks.map(c => ({
        id: c.id, area: c.area, selected: c.selected, type: c.command ? 'auto' : c.review ? 'review' : 'todo'
      })) }
    } else {
      const report = await runPlan(plan, root, false)
      const folder = saveReport(root, report)
      result = { status: report.status, level: report.level, file: join(folder, 'report.html'),
        checks: report.results.map(({id, area, status, metrics}) => ({id, area, status, metrics})) }
    }
  } else throw Error()
  console.log(JSON.stringify(result))
} catch {
  console.log(JSON.stringify({ status: 'BLOCKED', reason: '检查项目目录、配置、用例名称和运行依赖。使用本地命令查看详情。' }))
}
