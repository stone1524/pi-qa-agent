#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync, constants } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { areas, readPlan, starter } from './lib/config.mjs'
import { exitCodes, runPlan } from './lib/execute.mjs'
import { saveReport } from './lib/report.mjs'

const source = dirname(fileURLToPath(import.meta.url))
const usage = `AI QA · Node.js 22+
  node qa.mjs init [已有项目目录]
  node qa.mjs plan [smoke|ci|release] [项目目录]
  node qa.mjs run  [smoke|ci|release] [项目目录] [--verbose]
默认使用当前目录和 ci 档。plan 仅读取配置，不执行命令。--verbose 向终端显示原始输出。
仅执行已审查的项目测试。退出码 0 通过，1 失败，2 阻塞，3 待人工验收。`

function init(root) {
  const dest = join(root, '.qa')
  const path = join(root, 'qa.config.json')
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error('请选择已存在的项目目录')
  if (existsSync(dest) || existsSync(path)) throw new Error('项目已有 .qa 或 qa.config.json，未覆盖。请直接查看现有配置。')
  mkdirSync(dest)
  mkdirSync(join(dest, 'lib'))
  for (const file of ['qa.mjs', 'lib/config.mjs', 'lib/metrics.mjs', 'lib/execute.mjs', 'lib/report.mjs']) {
    copyFileSync(join(source, file), join(dest, file), constants.COPYFILE_EXCL)
  }
  writeFileSync(path, JSON.stringify(starter(basename(root) || '项目'), null, 2) + '\n', { flag: 'wx' })
  console.log('已创建 ' + path + ' 和独立执行器 ' + dest)
  console.log('请将 todo 替换为经过核对的测试命令，未接入项会阻塞对应档位。')
}

async function main(args) {
  const [action, ...options] = args
  if (!action || ['--help', '-h', 'help'].includes(action)) return console.log(usage)
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('需要 Node.js 22 或更高版本')
  if (action === 'init' && options.length <= 1) return init(resolve(options[0] ?? '.'))
  const verbose = action === 'run' && options.at(-1) === '--verbose'
  if (verbose) options.pop()
  if (!['plan', 'run'].includes(action) || options.length > 2 || options.some(x => x.startsWith('--')))
    throw new Error(usage)
  const [level = 'ci', dir = '.'] = options
  const root = resolve(dir)
  const plan = readPlan(root, level)
  console.log(plan.project + '  /  ' + level)
  if (action === 'plan') {
    for (const c of plan.checks) {
      const kind = !c.selected ? '本档未选' : c.todo ? '未接入' : c.review ? '人工' : '自动'
      console.log([kind, c.id, c.level, areas[c.area], c.title].join('  '))
    }
    return
  }
  const report = await runPlan(plan, root, verbose)
  const out = saveReport(root, report)
  console.log(report.status + '  ' + join(out, 'report.html'))
  process.exitCode = exitCodes[report.status]
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error('BLOCKED  ' + error.message)
  process.exitCode = 2
}
