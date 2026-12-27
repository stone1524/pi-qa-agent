import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { PNG } from 'pngjs'
import { matchTemplate } from '../vision/match.mjs'

function fixture(t) {
  const root = resolve(tmpdir())
  const dir = mkdtempSync(join(root, 'pi vision '))
  t.after(() => {
    assert.equal(dirname(resolve(dir)), root)
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  let index = 0
  return image => {
    const path = join(dir, `${index++}.png`)
    writeFileSync(path, Buffer.isBuffer(image) ? image : PNG.sync.write(image))
    return path
  }
}

function solid(width, height, rgba = [0, 0, 0, 255]) {
  const image = new PNG({ width, height })
  image.data.fill(Buffer.from(rgba))
  return image
}

test('透明边缘被忽略，左上角和大小包含透明边缘', t => {
  const save = fixture(t)
  const screen = solid(10, 8)
  const icon = solid(3, 3, [255, 255, 255, 0])
  icon.data.set([255, 0, 0, 255], 4 * 4)
  screen.data.set([255, 0, 0, 255], (6 * 10 + 8) * 4)
  assert.deepEqual(matchTemplate(save(screen), save(icon)), {
    found: true, score: 1, x: 7, y: 5, width: 3, height: 3,
  })
})

test('默认容许小幅色差，分数等于阈值时接受，低于阈值时拒绝', t => {
  const save = fixture(t)
  const screen = save(solid(6, 4, [10, 10, 10, 255]))
  const icon = save(solid(3, 3))
  const result = matchTemplate(screen, icon)
  assert.equal(result.score, 1 - 10 / 255)
  assert.equal(result.found, true)
  assert.equal(matchTemplate(screen, icon, { threshold: result.score }).found, true)
  assert.equal(matchTemplate(screen, icon, { threshold: 0.99 }).found, false)
})

test('缺失图标及完全透明截图都不会匹配不透明图标', t => {
  const save = fixture(t)
  const black = save(solid(2, 2))
  for (const color of [[255, 255, 255, 255], [0, 0, 0, 0]]) {
    const result = matchTemplate(save(solid(5, 4, color)), black)
    assert.equal(result.found, false)
    assert.equal(result.score, 0)
  }
})

test('只搜索完整落在指定区域内的模板，返回全图坐标', t => {
  const save = fixture(t)
  const frame = solid(12, 7)
  const icon = solid(3, 2, [22, 154, 201, 255])
  PNG.bitblt(icon, frame, 0, 0, 3, 2, 0, 0)
  PNG.bitblt(icon, frame, 0, 0, 3, 2, 8, 4)
  const screen = save(frame), target = save(icon)
  assert.equal(matchTemplate(screen, target).x, 0)
  const locate = region => matchTemplate(screen, target, { region })
  assert.deepEqual(locate({ x: 4, y: 2, width: 7, height: 4 }),
    { found: true, score: 1, x: 8, y: 4, width: 3, height: 2 })
  assert.equal(locate({ x: 3, y: 2, width: 7, height: 4 }).found, false)
  assert.deepEqual(locate({ x: 8, y: 4, width: 2, height: 2 }),
    { found: false, score: 0, x: -1, y: -1, width: 3, height: 2 })
})

test('错误文件、图像上限、空模板和非法参数均报错', t => {
  const save = fixture(t)
  const good = save(solid(10, 8))
  assert.throws(() => matchTemplate(save(Buffer.from('text')), good), /PNG/)
  const huge = PNG.sync.write(solid(1, 1))
  huge.writeUInt32BE(20_000_000, 16)
  assert.throws(() => matchTemplate(save(huge), good), /像素/)
  assert.throws(() => matchTemplate(good, save(solid(257, 256))), /像素/)
  assert.throws(() => matchTemplate(good, save(solid(2, 2, [1, 2, 3, 0]))), /透明/)
  for (const threshold of [-1, 1.1, NaN, '0.95']) {
    assert.throws(() => matchTemplate(good, good, { threshold }), /threshold/)
  }
  for (const x of [-1, 0.5, 9]) {
    assert.throws(() => matchTemplate(good, good, { region: { x, y: 0, width: 2, height: 1 } }), /region/)
  }
})

test('1080p 大图分区筛选后再验证完整图标', t => {
  const save = fixture(t)
  const frame = solid(1920, 1080)
  const icon = solid(48, 32, [48, 100, 234, 255])
  PNG.bitblt(solid(10, 16, [250, 250, 250, 255]), icon, 0, 0, 10, 16, 20, 8)
  PNG.bitblt(icon, frame, 0, 0, 48, 32, 1737, 985)
  const screen = save(frame), target = save(icon)
  const start = performance.now()
  const result = matchTemplate(screen, target)
  t.diagnostic(`1920 × 1080，48 × 32 模板，含 PNG 解码 ${Math.round(performance.now() - start)} ms`)
  assert.deepEqual(result, { found: true, score: 1, x: 1737, y: 985, width: 48, height: 32 })
})
