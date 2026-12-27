import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, parse, resolve, sep } from 'node:path'
import { PNG } from 'pngjs'

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const maxBytes = 48 * 1024 * 1024
const encode = image => PNG.sync.write(image, { deflateLevel: 2, filterType: 0 })

function decode(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || bytes.length > maxBytes ||
      !bytes.subarray(0, 8).equals(signature) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR') throw Error('仅接受 48 MiB 以内的 PNG')
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20)
  if (!w || !h || w * h > 10_000_000 || Math.max(w, h) > 16384) throw Error('PNG 尺寸超限或为空')
  return PNG.sync.read(bytes)
}

function excluded(width, height, ignore) {
  if (!Array.isArray(ignore) || ignore.length > 64) throw Error('忽略区域最多 64 个')
  const mask = new Uint8Array(width * height)
  for (const rect of ignore) {
    const { x, y, width: w, height: h } = rect ?? {}
    if (![x,y,w,h].every(Number.isSafeInteger) || x < 0 || y < 0 || w < 1 || h < 1 ||
        x + w > width || y + h > height) throw Error('忽略区域必须是基线图像内的整数矩形')
    for (let row = y; row < y + h; row++) mask.fill(1, row * width + x, row * width + x + w)
  }
  if (!mask.includes(0)) throw Error('忽略区域不能覆盖全部画面')
  return mask
}

function checkOptions(options, width, height) {
  const { tolerance = 20, maxRatio = 0.01, ignore = [] } = options
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255 ||
      !Number.isFinite(maxRatio) || maxRatio < 0 || maxRatio > 1) throw Error('色差容限或比例阈值无效')
  return { tolerance, maxRatio, mask: excluded(width, height, ignore) }
}

// 比较预乘透明度后的通道，透明像素下不可见的 RGB 变化不计为回归。
function differs(a, b, i, tolerance) {
  const u = a[i+3], v = b[i+3]
  return Math.abs(u - v) > tolerance ||
    Math.abs(a[i] * u - b[i] * v) > tolerance * 255 ||
    Math.abs(a[i+1] * u - b[i+1] * v) > tolerance * 255 ||
    Math.abs(a[i+2] * u - b[i+2] * v) > tolerance * 255
}

export function comparePng(baselineBuffer, currentBuffer, options = {}) {
  const before = decode(baselineBuffer), after = decode(currentBuffer)
  const { width, height } = before
  const { tolerance, maxRatio, mask } = checkOptions(options, width, height)
  const sizeMismatch = width !== after.width || height !== after.height
  const diff = new PNG({ width, height })
  let changed = 0, compared = 0
  // 暗色为忽略区域，红色为变化，灰色为一致。尺寸变化时不能对齐，整幅标记失败。
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4
    diff.data[i + 3] = 255
    if (mask[p]) {
      diff.data[i] = 25; diff.data[i+1] = 38; diff.data[i+2] = 60
      continue
    }
    compared++
    if (sizeMismatch || differs(before.data, after.data, i, tolerance)) {
      changed++
      diff.data[i] = 239; diff.data[i+1] = 37; diff.data[i+2] = 75
    } else {
      const shade = 180 + (after.data[i] + after.data[i+1] + after.data[i+2]) / 12
      diff.data[i] = diff.data[i+1] = diff.data[i+2] = shade
    }
  }
  const ratio = changed / compared
  return {
    pass: !sizeMismatch && ratio <= maxRatio, ratio, changed, compared, tolerance, maxRatio, sizeMismatch,
    baselineSize: [width, height], currentSize: [after.width, after.height], diff: encode(diff)
  }
}

function localDir(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || /^[\\/]{2}/.test(path) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path)) ||
      path.split(/[\\/]/).includes('..')) throw Error('需指定本地绝对目录')
  const dir = resolve(path)
  if (dir === parse(dir).root) throw Error('不能使用磁盘根目录')
  return dir
}

async function directory(path, create) {
  const root = parse(path).root
  let dir = root
  for (const part of path.slice(root.length).split(sep)) {
    dir = join(dir, part)
    const entry = await lstat(dir).catch(e => {
      if (e.code !== 'ENOENT' || !create) throw e
    })
    if (!entry) {
      try { await mkdir(dir, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
    }
    const stat = entry ?? await lstat(dir)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('视觉目录不允许链接或非目录')
  }
}

const exclusive = { flag: 'wx', mode: 0o600 }

// 用例要显式选择 record 或 compare。比较用的 ignore 区域不用于隐私脱敏。
export async function visualCheck({ baseDir, runDir, key, png, mode = 'off', options = {} } = {}) {
  if (mode === 'off') return { status: 'OFF' }
  try {
    if (!['record', 'compare'].includes(mode)) throw Error('未知的视觉回归模式')
    if (typeof key !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(key) ||
        key.includes('..') || key.endsWith('.') || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(key))
      throw Error('无效的视觉基线标识')
    const base = localDir(baseDir), run = localDir(runDir)
    if (base.toLowerCase() === run.toLowerCase()) throw Error('基线目录与本轮目录须分开')
    const baselineFile = join(base, key + '.png')
    if (mode === 'record') {
      const image = decode(png)
      checkOptions(options, image.width, image.height)
      await directory(base, true)
      await writeFile(baselineFile, encode(image), exclusive)
      return { status: 'RECORDED', baselineFile, imageFile: baselineFile }
    }
    await directory(base, false)
    const info = await lstat(baselineFile)
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) throw Error('基线文件无效')
    const { diff, pass, ...data } = comparePng(await readFile(baselineFile), png, options)
    await directory(run, true)
    const imageFile = join(run, key + '.current.png')
    const diffFile = join(run, key + '.diff.png')
    await writeFile(imageFile, png, exclusive)
    await writeFile(diffFile, diff, exclusive)
    return { status: pass ? 'PASS' : 'FAIL', ...data, baselineFile, imageFile, diffFile }
  } catch (error) {
    const reason = error.code === 'EEXIST' ? '文件已存在，拒绝覆盖基线或测试证据' :
      error.code === 'ENOENT' ? '基线缺失，请核对版本和设备后显式录制' :
      /^[\u4e00-\u9fff]/.test(error.message) ? error.message : '无法读取或保存视觉证据，请核对目录、图片及参数'
    return { status: 'BLOCKED', reason }
  }
}

// 仅在内存中缩放供评审的图像。以白色合成透明层，重新编码时丢弃附带元数据。
export function reviewPng(png) {
  const src = decode(png)
  const scale = Math.min(1, 1024 / Math.max(src.width, src.height))
  const width = Math.max(1, Math.round(src.width * scale))
  const height = Math.max(1, Math.round(src.height * scale))
  const out = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    const top = Math.floor(y * src.height / height), bottom = Math.floor((y+1) * src.height / height)
    for (let x = 0; x < width; x++) {
      const left = Math.floor(x * src.width / width), right = Math.floor((x+1) * src.width / width)
      let r = 0, g = 0, b = 0
      for (let row = top; row < bottom; row++) for (let col = left; col < right; col++) {
        const i = (row * src.width + col) * 4, alpha = src.data[i+3] / 255
        r += 255 - (255 - src.data[i]) * alpha
        g += 255 - (255 - src.data[i+1]) * alpha
        b += 255 - (255 - src.data[i+2]) * alpha
      }
      const pixels = (right - left) * (bottom - top), p = (y * width + x) * 4
      out.data[p] = Math.round(r / pixels)
      out.data[p+1] = Math.round(g / pixels)
      out.data[p+2] = Math.round(b / pixels)
      out.data[p+3] = 255
    }
  }
  return encode(out)
}
