import { existsSync, lstatSync, readFileSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { recognize } from './vision/ocr.mjs'
import { matchTemplate } from './vision/match.mjs'
import { openWeb, localOrigin } from './web.mjs'
import { sample } from './sample.mjs'
import { renderUI } from './ui-report.mjs'

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/
const validText = v => typeof v === 'string' && v.trim() && v.length <= 500
const has = (o, k) => Object.hasOwn(o, k)
function requireThat(test, reason) {
  if (!test) throw Error(reason)
}
function fields(obj, keys) {
  requireThat(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).every(k => keys.includes(k)), '用例缺少对象或包含未知字段')
}

function normalDir(path) {
  const stat = lstatSync(path)
  requireThat(stat.isDirectory() && !stat.isSymbolicLink(), '目录必须是项目内普通目录')
  return path
}
function localFile(dir, name) {
  const path = join(dir, name)
  requireThat(lstatSync(path).isFile(), '必须使用本地普通文件')
  return path
}

export function listCases(root) {
  const dir = join(root, 'qa-ui')
  if (!existsSync(dir)) return []
  return readdirSync(normalDir(dir), { withFileTypes: true }).filter(f =>
    f.isFile() && f.name.endsWith('.json') && idPattern.test(f.name.slice(0, -5))).map(f => f.name.slice(0, -5))
}

export function readCase(root, id, observation = false) {
  requireThat(typeof id === 'string' && idPattern.test(id), '用例 ID 仅限字母、数字、下划线和连字符')
  const dir = normalDir(join(root, 'qa-ui'))
  const file = localFile(dir, id + '.json')
  requireThat(lstatSync(file).size <= 65536, '用例超过 64 KiB')
  let spec
  try { spec = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
  catch { throw Error('用例不是有效的 UTF-8 JSON') }
  fields(spec, ['target','steps','keepEvidence','shareTree','shareOcr'])
  validate(spec, dir, observation)
  return spec
}

const locator = ['role','name','id']
const params = {
  tree: [], expect: [...locator,'text'], click: locator, fill: [...locator,'value'],
  press: [...locator,'key'], layout: ['tolerance'], errors: [], ocr: ['language','text'],
  image: ['template','threshold','region'], capture: []
}
function validate({target, steps, keepEvidence, shareTree, shareOcr}, dir, observation) {
  const kind = target?.kind
  if (kind === 'web') {
    fields(target, ['kind','url','width','height','channel'])
    localOrigin(target.url)
    if (has(target,'channel')) requireThat(['chrome','msedge','chromium'].includes(target.channel), '不支持此浏览器')
    for (const d of ['width','height']) if (has(target, d))
      requireThat(Number.isInteger(target[d]) && target[d] >= 240 && target[d] <= 3000, '视口尺寸须在 240–3000 之间')
  } else if (kind === 'windows') {
    fields(target, ['kind','pid','title'])
    requireThat(Number.isInteger(target.pid) && target.pid > 0 && validText(target.title), '需要测试窗口 PID 与精确标题')
  } else if (kind === 'android') {
    fields(target, ['kind','serial','packageName','dedicated'])
    requireThat(target.dedicated === true && validText(target.serial) && validText(target.packageName),
      '仅支持显式登记的专用测试设备与应用')
  } else throw Error('目标须为 web、windows 或 android')
  requireThat(keepEvidence === undefined || typeof keepEvidence === 'boolean', 'keepEvidence 必须为布尔值')
  requireThat(shareTree === undefined || typeof shareTree === 'boolean', 'shareTree 必须为布尔值')
  if (shareOcr !== undefined) requireThat(validText(shareOcr) && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(shareOcr), 'shareOcr 需要指定 OCR 语言')
  if (observation) return
  requireThat(Array.isArray(steps) && steps.length > 0 && steps.length <= 40, '需 1 到 40 步')
  for (const step of steps) {
    const a = step?.action
    requireThat(typeof a === 'string' && has(params, a), '未知操作')
    fields(step, ['action', ...params[a]])
    if (['layout','errors','fill','press'].includes(a) || (a === 'expect' && has(step, 'text')))
      requireThat(kind === 'web', '此操作只支持网页')
    if (['expect','click','fill','press'].includes(a)) {
      requireThat((validText(step.id) && !has(step,'name') && !has(step,'role')) ||
        (!has(step,'id') && validText(step.name) && validText(step.role)), '请选择唯一 id 或 role 与 name 组合')
    }
    if (a === 'fill') requireThat(validText(step.value), '填写内容必须为合成测试文字')
    if (a === 'press') requireThat(['Enter','Tab','Space','Escape','ArrowDown','ArrowUp'].includes(step.key), '不支持此按键')
    if (a === 'capture') requireThat(keepEvidence === true, '截图留存需要显式打开 keepEvidence')
    if (a === 'ocr' || has(step, 'text')) requireThat(validText(step.text), '须填写有效断言文字')
    if (has(step,'language')) requireThat(validText(step.language) && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(step.language), 'OCR 语言标签无效')
    if (a === 'layout' && has(step,'tolerance')) requireThat(Number.isInteger(step.tolerance) && step.tolerance >= 0, '溢出容差无效')
    if (a === 'image') {
      requireThat(typeof step.template === 'string' && /^[a-zA-Z0-9_-]{1,64}\.png$/.test(step.template), '模板须为同目录 PNG 文件名')
      localFile(dir, step.template)
      const threshold = has(step,'threshold') ? step.threshold : 0.96
      requireThat(Number.isFinite(threshold) && threshold > 0 && threshold <= 1, '匹配阈值须大于 0 且不大于 1')
      if (has(step, 'region')) {
        const r = step.region
        fields(r, ['x','y','width','height'])
        requireThat([r.x,r.y,r.width,r.height].every(Number.isSafeInteger) &&
          r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0, '图像搜索矩形无效')
      }
    }
  }
  requireThat(steps.some(s => ['expect','layout','errors','ocr','image'].includes(s.action)), '须包含至少一个可判定断言')
}

async function session(spec) {
  if (spec.target.kind === 'web') return openWeb(spec.target, spec.html)
  const adapter = spec.target.kind === 'windows' ?
    (await import('./windows/windows.mjs')).windowsStep : (await import('./android.mjs')).androidStep
  const perform = async step => {
    if (step.action !== 'expect') return adapter(spec.target, step)
    const { nodes } = await adapter(spec.target, { action: 'tree' })
    const matches = nodes.filter(n => step.id ? n.id === step.id : n.role === step.role && n.name === step.name)
    return { ok: matches.length === 1, matches: matches.length }
  }
  return { perform, close: async () => {} }
}

// 只观察初态，不执行用例中的输入和点击。明文共享由项目逐个目标开启。
export async function observe(root, id) {
  const spec = readCase(root, id, true)
  const app = await session(spec)
  try {
    const current = await app.perform({ action: 'tree' })
    const data = { id, kind: spec.target.kind, count: current.count ?? current.nodes.length }
    if (spec.shareTree) data.tree = current.tree?.slice(0, 5000) ??
      current.nodes.slice(0, 60).map(({role,id,name,depth}) => ({role,id,name:name?.slice(0,100),depth}))
    if (spec.shareOcr) {
      const temp = mkdtempSync(join(tmpdir(), 'qa-observe-'))
      try {
        const path = join(temp,'observe.png')
        await app.perform({action:'capture',path})
        const result = await recognize(path, spec.shareOcr)
        data.ocr = result.lines.slice(0, 40).map(line => line.text.slice(0, 120))
      } finally {
        rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
      }
    }
    return data
  } finally { await app.close() }
}

async function performStep(app, step, dir, scratch, out, index, keep) {
  const a = step.action
  if (a === 'tree') {
    const result = await app.perform(step)
    const count = result.count ?? result.nodes.length
    if (keep) writeFileSync(join(out, index + '-tree.json'), JSON.stringify(result, null, 2))
    return { ok: count > 0, count }
  }
  if (['ocr','image','capture'].includes(a)) {
    const path = join(keep ? out : scratch, index + '.png')
    await app.perform({ action:'capture', path })
    if (a === 'capture') return { ok: true }
    if (a === 'image') {
      const { found, ...match } = matchTemplate(path, localFile(dir, step.template), step)
      return { ok: found, threshold: step.threshold ?? 0.96, ...match }
    }
    const { lines, language } = await recognize(path, step.language)
    if (keep) writeFileSync(join(out, index + '-ocr.json'), JSON.stringify(lines, null, 2))
    const hits = lines.filter(line => line.text.trim() === step.text.trim())
    return { ok: hits.length === 1, matches: hits.length, lines: lines.length, language }
  }
  const result = await app.perform(step)
  return result.clicked === true ? { ok: true } : result
}

export async function runCase(root, id, demo = false) {
  const spec = demo ? null : readCase(root, id)
  const parent = join(root, '.qa-reports')
  mkdirSync(parent, { recursive: true })
  normalDir(parent)
  try { writeFileSync(join(parent, '.gitignore'), '*\n', { flag: 'wx' }) }
  catch (e) { if (e.code !== 'EEXIST') throw e }
  const out = mkdtempSync(join(parent, 'ui-' + (demo ? 'demo' : id) + '-'))
  const scratch = mkdtempSync(join(tmpdir(), 'pi-qa-'))
  const start = performance.now()
  const report = { id: demo ? 'demo' : id, kind: demo ? 'web' : spec.target.kind,
    startedAt: new Date().toISOString(), status: 'BLOCKED', steps: [] }
  let app, flow
  try {
    flow = demo ? sample(scratch) : spec
    const dir = demo ? scratch : join(root, 'qa-ui')
    report.planned = flow.steps.length
    app = await session(flow)
    for (const [i, step] of flow.steps.entries()) {
      const before = performance.now()
      const row = { index: i + 1, action: step.action, status: 'BLOCKED' }
      report.steps.push(row)
      try {
        const { ok, ...data } = await performStep(app, step, dir, scratch, out, i + 1, flow.keepEvidence)
        requireThat(typeof ok === 'boolean', '适配器没有返回结果')
        Object.assign(row, data, { status: ok ? 'PASS' : 'FAIL' })
        if (!ok) { report.status = 'FAIL'; break }
      } finally {
        row.durationMs = Math.round(performance.now() - before)
      }
    }
    if (report.steps.length === report.planned && report.steps.every(s => s.status === 'PASS')) report.status = 'PASS'
  } catch (e) {
    // 浏览器错误可能含有页面片段，不直接交给模型或写入报告。
    report.reason = /^[\u4e00-\u9fff]/.test(e.message) ? e.message.slice(0, 120) : '无法启动目标或完成操作，请检查运行环境与适配器'
  } finally {
    await app?.close().catch(() => {})
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
  }
  report.elapsedMs = Math.round(performance.now() - start)
  const file = join(out, 'ui-result.json')
  writeFileSync(file, JSON.stringify(report, null, 2) + '\n')
  writeFileSync(join(out, 'report.html'), renderUI(report, flow?.steps ?? []))
  if (process.env.QA_METRICS_FILE && report.status === 'PASS') {
    writeFileSync(process.env.QA_METRICS_FILE, JSON.stringify({
      steps: report.steps.length, elapsed_ms: report.elapsedMs,
      assertions: report.steps.filter(r => ['expect','ocr','image','errors','layout'].includes(r.action)).length
    }))
  }
  return { ...report, file }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, id] = process.argv.slice(2)
    if (mode === 'list') console.log(JSON.stringify(listCases(process.cwd())))
    else if (mode === 'observe' && id) console.log(JSON.stringify(await observe(process.cwd(), id)))
    else {
      requireThat(mode === 'demo' || (mode === 'run' && id), '用法为 ui.mjs demo | list | observe 用例ID | run 用例ID')
      const result = await runCase(process.cwd(), id, mode === 'demo')
      console.log(JSON.stringify(result, null, 2))
      process.exitCode = { PASS: 0, FAIL: 1, BLOCKED: 2 }[result.status]
    }
  } catch (e) {
    console.error('BLOCKED  ' + e.message)
    process.exitCode = 2
  }
}
