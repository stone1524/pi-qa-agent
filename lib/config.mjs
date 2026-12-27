import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { validateMetrics } from './metrics.mjs'

export const levels = ['smoke', 'ci', 'release']
export const areas = {
  functional: '功能', security: '安全与隐私', usability: '易用性',
  performance: '性能', reliability: '可靠性', compatibility: '兼容性',
  integration: '集成与契约', accessibility: '无障碍', data: '数据完整性',
  maintainability: '可维护性', observability: '可观测性', ai: 'AI 质量'
}

const required = {
  smoke: ['functional'],
  ci: ['security', 'usability', 'performance'],
  release: ['reliability', 'compatibility']
}

export function starter(project) {
  return { version: 1, project, checks: [
    { id: 'F01', area: 'functional', level: 'smoke', title: '核心用户任务',
      todo: '接入能核对最终业务结果的最短流程。' },
    { id: 'S01', area: 'security', level: 'ci', title: '数据保护',
      todo: '用合成数据验证正常业务输出与日志符合项目隐私规则。' },
    { id: 'U01', area: 'usability', level: 'ci', title: '操作反馈和错误恢复',
      todo: '覆盖帮助或引导、提示定位和纠正后重试。' },
    { id: 'P01', area: 'performance', level: 'ci', title: '关键路径性能预算',
      todo: '约定负载和预算，接入固定样本，至少校验 P95 和样本数。' },
    { id: 'R01', area: 'reliability', level: 'release', title: '状态与恢复',
      todo: '验证隔离环境中的中断恢复、重试上限及数据一致性。' },
    { id: 'C01', area: 'compatibility', level: 'release', title: '支持平台',
      todo: '按项目支持范围运行兼容性检查，并对照平台清单复核。' },
    { id: 'U02', area: 'usability', level: 'release', title: '真实用户试用',
      review: '请首次使用者独立完成核心任务，记录完成率、耗时、求助点与版本。' }
  ] }
}

const checkFields = ['id', 'area', 'level', 'title', 'command', 'todo', 'review', 'timeoutSec', 'metrics']
function fields(obj, names, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) ||
      Object.keys(obj).some(k => !names.includes(k))) {
    throw new Error(label + '格式有误或含未知字段')
  }
}
function brief(s) {
  return typeof s === 'string' && s.trim() && s.length <= 300 && !/\p{Cc}/u.test(s)
}

export function readPlan(root, level) {
  if (!levels.includes(level)) throw new Error('档位须为 smoke、ci 或 release')
  let raw, config
  try {
    raw = readFileSync(join(root, 'qa.config.json'), 'utf8')
    config = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('请检查项目根目录的 qa.config.json 是否存在且为有效的 UTF-8 JSON')
  }
  fields(config, ['version', 'project', 'checks'], '配置')
  const { version, project, checks } = config
  if (version !== 1 || !brief(project) || !Array.isArray(checks) || !checks.length)
    throw new Error('配置须含 version 1、项目名 project 和非空 checks 数组')

  const ids = new Set()
  for (const [i, c] of checks.entries()) {
    const label = '第 ' + (i + 1) + ' 项'
    fields(c, checkFields, label)
    if (typeof c.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(c.id) ||
        ids.has(c.id) || !brief(c.title) || !levels.includes(c.level) ||
        typeof c.area !== 'string' || !Object.hasOwn(areas, c.area))
      throw new Error(label + '的 id 重复或 id、title、area、level 不合规')
    ids.add(c.id)
    if (['command', 'todo', 'review'].filter(key => Object.hasOwn(c, key)).length !== 1)
      throw new Error(c.id + ' 必须且只能指定 command、todo、review 之一')
    if (!Object.hasOwn(c, 'command')) {
      if (!brief('review' in c ? c.review : c.todo) || 'metrics' in c || 'timeoutSec' in c)
        throw new Error(c.id + ' 需有简短说明，非执行项不能指定指标或超时')
      continue
    }
    if (!Array.isArray(c.command) || !c.command.length ||
        !c.command.every(x => typeof x === 'string' && !x.includes('\0')) || !c.command[0].trim())
      throw new Error(c.id + ' 的 command 须为非空参数数组')
    if ('timeoutSec' in c && (!Number.isInteger(c.timeoutSec) || c.timeoutSec < 1 || c.timeoutSec > 3600))
      throw new Error(c.id + ' 的 timeoutSec 须为 1 到 3600 的整数')
    if ('metrics' in c || c.area === 'performance') {
      try { validateMetrics(c.metrics) }
      catch (error) { throw new Error(c.id + ' 的 ' + error.message) }
    }
  }
  const active = levels.slice(0, levels.indexOf(level) + 1)
  for (const stage of active) {
    const missing = required[stage].filter(area => !checks.some(c =>
      c.area === area && levels.indexOf(c.level) <= levels.indexOf(stage)))
    if (missing.length) throw new Error(stage + ' 缺少必需领域 ' + missing.join(', '))
  }
  return { project, level, configHash: createHash('sha256').update(raw).digest('hex'),
    checks: checks.map(c => ({ ...c, selected: active.includes(c.level) })) }
}
