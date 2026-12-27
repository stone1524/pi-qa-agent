import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { XMLParser } from 'fast-xml-parser'
import { PNG } from 'pngjs'

const run = promisify(execFile)
const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '', attributesGroupName: 'attrs',
  isArray: name => name === 'node', maxNestedTags: 66
})
const nodeLimit = 1000
const nonempty = value => typeof value === 'string' && value.trim().length > 0

function assertTarget(serial, packageName, step) {
  if (!nonempty(serial) || !/^[\w][\w.:-]{0,127}$/.test(serial)) {
    throw new Error('请指定一台模拟器或专用测试机的序列号')
  }
  if (!nonempty(packageName) || !/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(packageName) ||
      /^(android|com\.android|com\.google\.android\.permissioncontroller)(\.|$)/.test(packageName)) {
    throw new Error('请指定非系统应用的完整测试包名')
  }
  if (!['tree', 'click', 'capture'].includes(step?.action)) throw new Error('不支持的 Android 操作')
  if (step.action === 'click') {
    const byId = nonempty(step.id) && !step.role && !step.name
    const byLabel = !step.id && nonempty(step.role) && nonempty(step.name)
    if (!byId && !byLabel) throw new Error('点击需要唯一 id 或完整的 role 和 name')
  }
  if (step.action === 'capture' &&
      (!nonempty(step.path) || !isAbsolute(step.path) || /^[\\/]{2}/.test(step.path) || !/\.png$/i.test(step.path))) {
    throw new Error('截图需要本地绝对 PNG 路径')
  }
}

function parseTree(dump, packageName) {
  // UIAutomator 有时会在 XML 后输出一行成功消息。
  const xml = dump.match(/<hierarchy\b[^]*<\/hierarchy>/)?.[0]
  if (!xml || /<(?!\/?(?:node|hierarchy)[\s/>])/.test(xml)) throw new Error('未取得有效的 Android 控件树')
  if ((xml.match(/<node\b/g) || []).length > nodeLimit) throw new Error('Android 控件超过 1000 个')
  let roots
  try {
    roots = parser.parse(xml, true).hierarchy.node
  } catch {
    throw new Error('Android 控件树格式错误或层级过深')
  }
  if (roots?.length !== 1) throw new Error('只支持单窗口测试应用')

  const nodes = []
  function visit({ attrs: a, node = [] }, depth) {
    if (depth > 64 || nodes.length >= nodeLimit) throw new Error('Android 控件树超出限制')
    if (a?.package !== packageName) throw new Error('控件树包含其他应用或系统弹窗')
    if (a.password !== 'false' || /password|passcode|密码|口令/i.test([a['resource-id'], a['content-desc'], a.text].join(' '))) {
      throw new Error('拒绝读取或操作密码界面')
    }
    const bounds = /^\[(\d{1,5}),(\d{1,5})\]\[(\d{1,5}),(\d{1,5})\]$/.exec(a.bounds)
    if (!bounds || !a.class) throw new Error('缺少控件类型或有效坐标')
    const [, x, y, right, bottom] = bounds.map(Number)
    if (right < x || bottom < y) throw new Error('Android 控件坐标异常')
    nodes.push({
      role: a.class, name: a['content-desc'] || a.text || '', id: a['resource-id'] || '',
      x, y, width: right - x, height: bottom - y, depth,
      clickable: a.clickable === 'true', enabled: a.enabled === 'true'
    })
    for (const child of node) visit(child, depth + 1)
  }
  visit(roots[0], 0)
  if (!nodes[0].width || !nodes[0].height) throw new Error('测试窗口不可见')
  return nodes
}

function clickPosition(nodes, step) {
  const matches = nodes.filter(n => step.id ? n.id === step.id : n.role === step.role && n.name === step.name)
  if (matches.length !== 1) throw new Error('找不到唯一匹配的 Android 控件')
  const [target] = matches
  if (!target.enabled || !target.clickable || !target.width || !target.height) throw new Error('目标控件不可点击')
  const x = target.x + Math.floor(target.width / 2)
  const y = target.y + Math.floor(target.height / 2)
  const root = nodes[0]
  if (x < root.x || y < root.y || x >= root.x + root.width || y >= root.y + root.height) {
    throw new Error('点击位置超出测试窗口')
  }
  return [String(x), String(y)]
}

function maskOutsideApp(bytes, { x, y, width, height }) {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47 ||
      bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16_000_000) throw new Error('截图无效或超过 1600 万像素')
  const png = PNG.sync.read(bytes)
  if (x + width > png.width || y + height > png.height) throw new Error('截图与测试窗口尺寸不符')
  // 保持原始像素坐标，应用根节点之外的内容不落盘。
  for (let row = 0; row < png.height; row++) {
    const start = row * png.width * 4
    const end = start + png.width * 4
    if (row < y || row >= y + height) png.data.fill(0, start, end)
    else {
      png.data.fill(0, start, start + x * 4)
      png.data.fill(0, start + (x + width) * 4, end)
    }
  }
  return PNG.sync.write(png)
}

/** 仅用于显式指定的单窗口测试设备。第三参数供离线测试替换进程调用。 */
export async function androidStep({ serial, packageName }, step, execute = run) {
  assertTarget(serial, packageName, step)
  const deadline = Date.now() + 30_000
  async function adb(args, image = false) {
    const timeout = Math.min(deadline - Date.now(), 10_000)
    if (timeout <= 0) throw new Error('Android 测试步骤超时')
    try {
      const { stdout } = await execute('adb', ['-s', serial, ...args], {
        shell: false, windowsHide: true, timeout,
        encoding: image ? 'buffer' : 'utf8', maxBuffer: image ? 32 * 1024 ** 2 : 2 * 1024 ** 2
      })
      return stdout
    } catch {
      throw new Error('ADB 操作失败、超时或输出超限，请核对测试设备和平台工具')
    }
  }

  async function checkFocus() {
    const display = await adb(['exec-out', 'dumpsys', 'window', 'displays'])
    const focus = [...display.matchAll(/^\s*mCurrentFocus\s*=\s*([^\r\n]+)/gm)]
    const owner = focus[0]?.[1].match(/^Window\{\S+\s+u\d+\s+([\w.]+)\/[^\s}]+\}/)?.[1]
    if (focus.length !== 1 || owner !== packageName ||
        /(?:mKeyguardShowing|isStatusBarKeyguard|mInputShown|mShowingLockscreen)=true/.test(display)) {
      throw new Error('无法确认测试包独占前台，请关闭其他窗口、输入法或系统弹窗')
    }
    return focus[0][1]
  }
  const initialFocus = await checkFocus()
  async function readTree() {
    const dump = await adb(['exec-out', 'uiautomator', 'dump', '/dev/tty'])
    const nodes = parseTree(dump, packageName)
    if (await checkFocus() !== initialFocus) throw new Error('测试窗口已切换')
    return nodes
  }
  const nodes = await readTree()
  if (step.action === 'tree') return { nodes }
  if (step.action === 'click') {
    const point = clickPosition(nodes, step)
    const response = await adb(['shell', 'input', 'tap', ...point])
    if (response.trim()) throw new Error('Android 点击未得到正常确认')
    await checkFocus()
    return { clicked: true }
  }
  const bytes = await adb(['exec-out', 'screencap', '-p'], true)
  if (!isDeepStrictEqual(nodes, await readTree())) throw new Error('截图期间控件树发生变化，未保存')
  await writeFile(step.path, maskOutsideApp(bytes, nodes[0]), { flag: 'wx', mode: 0o600 })
  return { path: step.path }
}
