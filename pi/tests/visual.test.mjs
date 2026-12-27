import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { PNG } from 'pngjs'
import { comparePng, reviewPng, visualCheck } from '../auto/visual.mjs'

function image(width = 4, height = 3, changed = []) {
  const data = Buffer.alloc(width * height * 4)
  data.fill(Buffer.from([0, 0, 0, 255]))
  for (const [p, rgba] of changed) data.set(rgba, p * 4)
  return PNG.sync.write({ data, width, height })
}

function dirs(t) {
  const parent = resolve(tmpdir())
  const root = mkdtempSync(join(parent, 'pi visual test '))
  t.after(() => {
    assert.equal(dirname(resolve(root)), parent)
    rmSync(root, { force:true, recursive:true, maxRetries:3 })
  })
  return { baseDir: join(root, 'baseline'), runDir: join(root, 'run'), key: 'desktop.home-1', png:image() }
}

test('逐像素差异采用含等号阈值，并在差异图突出标记', () => {
  const current = image(4, 3, [[0,[20,0,0,255]], [11,[0,21,0,255]]])
  const result = comparePng(image(),current,{maxRatio:1/12})
  assert.equal(result.pass, true)
  assert.equal(result.compared,12)
  assert.equal(result.changed,1)
  const {data} = PNG.sync.read(result.diff)
  assert.equal(data[0], data[1])
  assert.ok(data[44] > data[45])
  assert.equal(comparePng(image(),current).pass,false)
})

test('忽略区域有重叠时只扣除一次，拒绝遮挡全部内容或越界', () => {
  const a = {x:0,y:0,width:2,height:2}
  const b = {x:1,y:1,width:3,height:2}
  const result = comparePng(image(),image(4,3,[[0,[255,0,0,255]]]),{ignore:[a,b]})
  assert.equal(result.pass, true)
  assert.equal(result.compared,3)
  assert.throws(() => comparePng(image(),image(),{ignore:[{...a,width:4,height:3}]}),/全部/)
  assert.throws(() => comparePng(image(),image(),{ignore:[{...a,x:-1}]}),/矩形/)
})

test('尺寸不同时强制判为失败，透明像素不比较不可见底色', () => {
  const result = comparePng(image(),image(3,4),{maxRatio:1})
  assert.equal(result.sizeMismatch,true)
  assert.equal(result.pass,false)
  assert.equal(result.ratio,1)
  assert.equal(comparePng(image(1,1,[[0,[255,0,0,0]]]), image(1,1,[[0,[0,0,255,0]]])).pass,true)
})

test('默认关闭和缺失基线均不写入，录制与比较都拒绝覆盖已有文件', async t => {
  const opts = dirs(t)
  assert.deepEqual(await visualCheck(opts), {status:'OFF'})
  const missing = await visualCheck({...opts,mode:'compare'})
  assert.equal(missing.status,'BLOCKED')
  assert.match(missing.reason,/基线/)
  assert.ok(!existsSync(opts.baseDir) && !existsSync(opts.runDir))
  const first = await visualCheck({...opts,mode:'record'})
  assert.equal(first.status,'RECORDED')
  assert.ok(!existsSync(opts.runDir))
  const baseline = readFileSync(first.baselineFile)
  const yellow = image(4,3,[[0,[255,255,0,255]]])
  assert.equal((await visualCheck({...opts,mode:'record',png:yellow})).status,'BLOCKED')
  assert.deepEqual(readFileSync(first.baselineFile), baseline)
  const same = await visualCheck({...opts,mode:'compare'})
  assert.equal(same.status,'PASS')
  assert.equal((await visualCheck({...opts,mode:'compare',png:yellow})).status,'BLOCKED')
  assert.deepEqual(readFileSync(same.imageFile),opts.png)
  const diff = await visualCheck({...opts,mode:'compare',runDir:opts.runDir+'2',png:yellow})
  assert.equal(diff.status,'FAIL')
  assert.equal(diff.changed,1)
  assert.ok(existsSync(diff.diffFile))
  assert.equal(Object.hasOwn(diff,'diff'),false)
  assert.equal(JSON.parse(JSON.stringify(diff)).compared,12)
})

test('路径仅限显式本地目录和普通文件名，不经由链接写入', async t => {
  const opts = dirs(t)
  for (const other of [{key:'../link'}, {key:'CON'}, {key:'a\\x'}, {baseDir:'other'}, {runDir:opts.baseDir}]) {
    assert.equal((await visualCheck({...opts,...other,mode:'record'})).status,'BLOCKED')
  }
  assert.equal((await visualCheck({...opts,mode:'record'})).status,'RECORDED')
  symlinkSync(opts.baseDir,opts.runDir,process.platform === 'win32' ? 'junction' : 'dir')
  const blocked = await visualCheck({...opts, mode:'compare'})
  assert.equal(blocked.status,'BLOCKED')
  assert.ok(!existsSync(join(opts.baseDir,opts.key+'.diff.png')))
})

test('评审图片仅在内存缩放，宽高比保持且透明区域变白', () => {
  const thumb = PNG.sync.read(reviewPng(image(2048,128)))
  assert.equal(thumb.width,1024)
  assert.equal(thumb.height,64)
  const small = PNG.sync.read(reviewPng(image(1,1,[[0,[0,0,0,0]]])))
  assert.deepEqual([...small.data],[255,255,255,255])
  const oversized = image()
  oversized.writeUInt32BE(65536,16)
  assert.throws(() => reviewPng(oversized), /尺寸/)
  assert.throws(() => comparePng(image(),Buffer.from('broken')), /PNG/)
  assert.throws(() => comparePng(image(),image(),{maxRatio: NaN}), /阈值/)
})
