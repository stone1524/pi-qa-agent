import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { androidStep } from '../android.mjs'

const target = { serial: 'emulator-5554', packageName: 'org.example.qa' }
const focus = '  mCurrentFocus=Window{1a2b u0 org.example.qa/.HomeActivity}\r\n'
const button = '<node class="android.widget.Button" package="org.example.qa" password="false" enabled="true" clickable="true" resource-id="org.example.qa:id/save" text="保存" content-desc="Save &amp; exit" bounds="[3,4][10,9]" />'
const dump = (content = button) =>
  '<?xml version="1.0"?><hierarchy rotation="0"><node class="android.widget.FrameLayout" package="org.example.qa" password="false" bounds="[1,2][19,10]">' +
  content + '</node></hierarchy>UI hierchary dumped to: /dev/tty'
const click = { action: 'click', id: 'org.example.qa:id/save' }

// 每个步骤都注入内存桩，整个测试不执行任何外部命令。
function device({ displays = [focus], trees = [dump()], image, fail = false } = {}) {
  const calls = []
  async function execute(binary, args, options) {
    calls.push({ binary, args, options })
    if (fail) throw new Error('private device log')
    const command = args.slice(2).join(' ')
    if (command === 'exec-out dumpsys window displays') return { stdout: displays.length > 1 ? displays.shift() : displays[0] }
    if (command === 'exec-out uiautomator dump /dev/tty') return { stdout: trees.length > 1 ? trees.shift() : trees[0] }
    if (command === 'exec-out screencap -p') return { stdout: image }
    if (command.startsWith('shell input tap ')) return { stdout: '' }
    throw new Error('未预期的 ADB 模拟请求')
  }
  return { calls, perform: (step, config = target) => androidStep(config, step, execute) }
}

test('树按深度优先展开，保留原生类型、资源 ID、描述和矩形', async () => {
  const { perform, calls } = device()
  const { nodes } = await perform({ action: 'tree' })
  assert.equal(nodes.length, 2)
  assert.equal(nodes[0].depth, 0)
  assert.deepEqual(nodes[1], {
    role: 'android.widget.Button', name: 'Save & exit', id: click.id, x: 3, y: 4,
    width: 7, height: 5, depth: 1, enabled: true, clickable: true
  })
  for (const { binary, args, options } of calls) {
    assert.equal(binary, 'adb')
    assert.deepEqual(args.slice(0, 2), ['-s', target.serial])
    assert.equal(options.shell, false)
    assert.ok(options.timeout > 0 && options.timeout <= 10_000)
    assert.ok(options.maxBuffer <= 2 * 1024 ** 2)
  }
})

test('两种定位方式只点击一次，参数为控件中心的整数像素', async () => {
  for (const step of [click, { action: 'click', role: 'android.widget.Button', name: 'Save & exit' }]) {
    const { perform, calls } = device()
    assert.deepEqual(await perform(step), { clicked: true })
    const taps = calls.filter(c => c.args.includes('tap'))
    assert.deepEqual(taps.map(c => c.args.slice(2)), [['shell', 'input', 'tap', '6', '6']])
  }
})

test('未指定测试机、非测试包、坐标点击与相对路径在请求前被拒绝', async () => {
  const { perform, calls } = device()
  await assert.rejects(perform(click, { ...target, serial: '' }), /序列号/)
  await assert.rejects(perform(click, { ...target, packageName: 'com.android.systemui' }), /包名/)
  await assert.rejects(perform({ action: 'click', x: 5, y: 5 }), /点击需要/)
  await assert.rejects(perform({ action: 'capture', path: 'frame.png' }), /绝对/)
  assert.equal(calls.length, 0)
})

test('前台弹窗、失焦、外部控件或密码框均不得点击和截图', async () => {
  const popup = focus.replace('org.example.qa', 'com.android.permissioncontroller')
  for (const setup of [
    { displays: ['mCurrentFocus=null'] },
    { displays: [focus, popup] },
    { displays: [focus + 'mKeyguardShowing=true'] },
    { trees: [dump(button.replace('org.example.qa', 'org.example.other'))] },
    { trees: [dump(button.replace('password="false"', 'password="true"'))] }
  ]) {
    for (const step of [click, { action: 'capture', path: join(tmpdir(), 'blocked.png') }]) {
      const { perform, calls } = device(structuredClone(setup))
      await assert.rejects(perform(step), /前台|弹窗|密码/)
      assert.ok(calls.every(c => !c.args.includes('tap') && !c.args.includes('screencap')))
    }
  }
})

test('拒绝重名、不可用、越界和超量控件，底层异常不携带设备日志', async () => {
  for (const content of [button + button, button.replace('enabled="true"', 'enabled="false"'),
    button.replace('clickable="true"', 'clickable="false"'), button.replace('[3,4][10,9]', '[50,50][60,60]'),
    button.repeat(1000)]) {
    const { perform, calls } = device({ trees: [dump(content)] })
    await assert.rejects(perform(click), /唯一|不可点击|超出|超过/)
    assert.ok(calls.every(c => !c.args.includes('tap')))
  }
  await assert.rejects(device({ fail: true }).perform(click), error =>
    error.message.includes('ADB') && !error.message.includes('private'))
})

test('只保存稳定测试窗口，屏蔽范围外像素且不覆盖已有文件', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-android-'))
  const path = join(dir, '测试窗口.png')
  t.after(async () => {
    await unlink(path).catch(() => {})
    await rmdir(dir)
  })
  const frame = new PNG({ width: 20, height: 12 })
  frame.data.fill(255)
  const image = PNG.sync.write(frame)
  const step = { action: 'capture', path }
  const changed = device({ image, trees: [dump(), dump(button.replace('Save', 'Done'))] })
  await assert.rejects(changed.perform(step), /发生变化/)
  assert.deepEqual(await readdir(dir), [])
  const { perform } = device({ image })
  assert.deepEqual(await perform(step), { path })
  const png = PNG.sync.read(await readFile(path))
  assert.equal(png.width, 20)
  assert.equal(png.height, 12)
  assert.equal(png.data[0], 0)
  assert.equal(png.data[(20 * 2 + 1) * 4], 255)
  assert.equal(png.data.at(-1), 0)
  await assert.rejects(perform(step), { code: 'EEXIST' })
})
