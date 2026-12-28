import { createHash } from 'node:crypto'
import { androidStep } from '../android.mjs'
import { windowsStep } from '../windows/windows.mjs'
import { identity } from './steps.mjs'

// Only fixed, presentation-only navigation labels can become clicks. The target
// must still be a dedicated test app. Labels cannot prove application semantics.
const navigation = /^(?:about|details|help|overview|faq|preview|show details|expand|collapse|关于|详情|帮助|概览|常见问题|预览|查看详情|展开|收起)$/iu
const assertionOnly = /^(?:save|saved|cancel|submit|search|ready|done|保存|已保存|取消|提交|搜索|就绪|完成)$/iu
const sensitive = /account|password|passcode|credential|secret|token|phone|email|login|sign.?in|recipient|密码|账号|登录|验证码/iu
const unsafeAction = /delete|remove|clear|reset|save|submit|send|pay|order|buy|confirm|install|permission|system|admin|publish|export|logout|付款|支付|删除|发送|保存|授权|提交/iu
const validId = id => typeof id === 'string' && id.length <= 160 &&
  /^(?:[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+:id\/)?[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(id) &&
  !/\d{5}/.test(id) && !sensitive.test(id)
const validLabel = node => typeof node?.role === 'string' && /^[a-zA-Z.]{1,64}$/.test(node.role) &&
  typeof node.name === 'string' && (navigation.test(node.name) || assertionOnly.test(node.name))
const matches = (nodes, key) => nodes.filter(n => key.id ? n.id === key.id : n.role === key.role && n.name === key.name)
const visible = n => n.width > 0 && n.height > 0
const blocked = reason => ({ status: 'BLOCKED', reason })
const interrupted = signal => blocked(signal?.aborted ? '执行已取消' : '未能确认目标应用或操作状态，请复核测试环境')
const assertStep = key => ({ action: 'expect', ...key })

function choices(nodes) {
  const result = []
  for (const n of nodes) {
    if (!visible(n) || sensitive.test(n.id) || sensitive.test(n.name)) continue
    const keys = []
    if (validId(n.id) && matches(nodes, { id: n.id }).length === 1) keys.push({ id: n.id })
    if (validLabel(n) && matches(nodes, { role: n.role, name: n.name }).length === 1)
      keys.push({ role: n.role, name: n.name })
    if (keys.length) result.push({ n, keys })
  }
  return result
}

function navigable(n, kind) {
  if (!visible(n) || !validLabel(n) || !navigation.test(n.name) ||
      unsafeAction.test(n.id) || (n.id && !validId(n.id))) return false
  return kind === 'windows' ? n.role === 'Button' && n.enabled !== false :
    n.role === 'android.widget.Button' && n.enabled === true && n.clickable === true
}

// The optional final function is used by isolated tests with synthetic nodes.
// JSON input cannot supply it. Production calls always use the platform adapters.
function connect(target, signal, testAdapter) {
  if (target?.dedicated !== true || !['windows', 'android'].includes(target.kind)) return null
  const adapter = testAdapter ?? (target.kind === 'android' ? androidStep : windowsStep)
  return async step => {
    signal?.throwIfAborted()
    const result = await adapter(target, step)
    signal?.throwIfAborted()
    if (step.action === 'tree') {
      if (!Array.isArray(result?.nodes) || !result.nodes.length || result.nodes.length > 1000) throw Error()
      return result.nodes
    }
    if (!result?.clicked) throw Error()
  }
}

function isKey(key) {
  return key && ((validId(key.id) && Object.keys(key).length === 1) ||
    (validLabel(key) && Object.keys(key).length === 2))
}

function check(nodes, key, hint, index, expected) {
  const found = matches(nodes, key)
  if (found.length === 1 && visible(found[0])) {
    if ((isKey(hint) && !matches(found,hint).length) || (expected && identity(found[0])!==expected))
      return { status:'FAIL', index, step:index+1, reason:'控件身份发生变化' }
    return { status: 'PASS' }
  }
  const result = { status: 'FAIL', index, step:index+1, reason: found.length > 1 ? '控件不唯一' : '控件缺失或不可见' }
  // A suggestion is evidence for review. Never silently execute a replacement.
  if (!found.length && isKey(hint)) {
    const candidates = matches(nodes, hint)
    if (candidates.length === 1 && visible(candidates[0]) &&
        !sensitive.test(candidates[0].id) && !sensitive.test(candidates[0].name)) {
      result.suggestion = { index, selector: hint }
    }
  }
  return result
}

export async function replayNative(target, steps, opts = {}, testAdapter) {
  const run = connect(target, opts.signal, testAdapter)
  if (!run) return blocked('需要明确登记的专用测试应用')
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 40 || steps.at(-1)?.action !== 'expect')
    return blocked('原生用例应为 1 到 40 步，最后一步需有控件断言')
  for (const step of steps) {
    if (!step || typeof step !== 'object') return blocked('步骤格式错误')
    const { action, identity:expected, ...key } = step
    if (expected!==undefined && (!key.id || typeof expected!=='string' || !/^[a-f0-9]{16}$/.test(expected)))
      return blocked('控件身份记录无效')
    if (action === 'tree' && !Object.keys(key).length) continue
    if (!['expect', 'click'].includes(action) || !isKey(key)) return blocked('不支持的步骤或控件定位器')
    if (action === 'click' && opts.interact !== true) return blocked('当前为只读模式')
  }
  try {
    for (const [index, step] of steps.entries()) {
      const nodes = await run({ action: 'tree' })
      if (step.action === 'tree') continue
      const hint = opts.hints?.[index]
      const result = check(nodes, step, hint, index, step.identity)
      if (result.status !== 'PASS') return result
      if (step.action !== 'click') continue
      const [n] = matches(nodes, step)
      if (!navigable(n, target.kind) || (hint && !matches([n], hint).length))
        return blocked('界面已变化或目标不属于允许的只读导航按钮')
      const {identity:stamp,...action}=step
      await run(action)
    }
    return { status: 'PASS' }
  } catch { return interrupted(opts.signal) }
}

export async function exploreNative(target, opts = {}, testAdapter) {
  const cases = []
  const run = connect(target, opts.signal, testAdapter)
  if (!run) return { ...blocked('需要明确登记的专用测试应用'), cases }
  const max = opts.maxCases ?? 6
  if (!Number.isInteger(max) || max < 1 || max > 30) return { ...blocked('用例数须在 1 到 30 之间'), cases }

  const path = [{ action: 'tree' }]
  const hints = {}
  const seen = new Set()
  let clicks = 0
  const addCase = (key, hint, fresh) => {
    const steps = [...path, assertStep(key)]
    const id = 'native-' + createHash('sha256').update(JSON.stringify(steps)).digest('hex').slice(0, 16)
    const index = steps.length - 1
    const result = check(fresh, key, hint, index)
    const alternatives = { ...hints }
    if (hint) alternatives[index] = hint
    cases.push({ id, steps, hints: alternatives, ...result })
    return result
  }
  try {
    let nodes = await run(path[0])
    while (cases.length < max && path.length < 40) {
      const available = choices(nodes)
      const route = opts.interact === true && path.length + 3 <= 40 &&
        available.find(({ n }) => navigable(n, target.kind) && !seen.has(n.name.toLowerCase()))
      if (!route) {
        // Re-read so a transient or disappearing control cannot verify itself.
        const fresh = await run(path[0])
        for (const { keys: [key, hint] } of available) {
          if (cases.length >= max) break
          if (matches([path.at(-1)], key).length) continue
          addCase(key, hint, fresh)
        }
        break
      }

      const [key, hint] = route.keys
      const before = await run(path[0])
      const live = matches(before, key)
      if (live.length !== 1 || live[0].name !== route.n.name || !navigable(live[0], target.kind))
        return { ...blocked('导航控件身份发生变化，已停止操作'), cases, clicks }
      seen.add(route.n.name.toLowerCase())
      if (hint) hints[path.length] = hints[path.length + 1] = hint
      const click = { action: 'click', ...key }
      path.push(assertStep(key), click)
      await run(click)
      clicks++
      const after = await run(path[0])
      // Require a newly addressable control, not incidental text, coordinates or timestamps.
      const keys = choices(after).map(c => c.keys).find(ks => ks.some(k => !matches(before,k).length))
      if (!keys) return { ...blocked('操作后未观察到可复验的新控件，需人工判断'), cases, clicks }
      const post = keys.find(k => !matches(before,k).length)
      const alt = keys.find(k => k !== post && !matches(before,k).length)
      nodes = await run(path[0])
      const result = addCase(post, alt, nodes)
      if (result.status !== 'PASS') break
      if (alt) hints[path.length] = alt
      path.push(assertStep(post))
    }
  } catch { return { ...interrupted(opts.signal), cases, clicks } }
  if (!cases.length) return { ...blocked('没有发现可安全定位的唯一控件'), cases, clicks }
  return { status: cases.some(c => c.status === 'FAIL') ? 'FAIL' : 'PASS', cases, clicks }
}
