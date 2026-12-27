import { readFileSync, statSync } from 'node:fs'
import { PNG } from 'pngjs'

const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const MAX_COMPARISONS = 64_000_000

function readPng(path, label, limit) {
  const stat = statSync(path)
  if (!stat.isFile() || stat.size > 48 * 1024 * 1024) throw new Error(label + '必须是 48 MiB 以内的 PNG 文件')
  const bytes = readFileSync(path)
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_HEADER) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error(label + '不是有效的 PNG 文件')
  }
  const pixels = bytes.readUInt32BE(16) * bytes.readUInt32BE(20)
  if (!pixels || pixels > limit) throw new RangeError(`${label}须为 1 至 ${limit} 像素`)
  return PNG.sync.read(bytes)
}

function visiblePixels(template, stride) {
  const pixels = []
  const { width, data } = template
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue
    const offset = 4 * (Math.floor(i / 4 / width) * stride + (i / 4) % width)
    pixels.push({ offset, r: data[i], g: data[i + 1], b: data[i + 2], a: data[i + 3] })
  }
  if (!pixels.length) throw new Error('模板不能完全透明')
  return pixels
}

// 分组取局部亮度极值，避免小面积的文字或图案被均匀底色淹没。
function anchors(pixels, budget) {
  const selected = []
  const groups = Math.floor(budget / 2)
  for (let i = 0; i < groups; i++) {
    const start = Math.floor(i * pixels.length / groups)
    const end = Math.floor((i + 1) * pixels.length / groups)
    let dark = pixels[start], light = pixels[start]
    let low = Infinity, high = -Infinity
    for (let j = start; j < end; j++) {
      const p = pixels[j]
      const luma = 3 * p.r + 6 * p.g + p.b
      if (luma < low) { low = luma; dark = p }
      if (luma >= high) { high = luma; light = p }
    }
    selected.push(dark, light)
  }
  return selected
}

function distance(data, start, points, cutoff) {
  let sum = 0
  for (let j = 0; j < points.length; j++) {
    const p = points[j]
    const i = start + p.offset
    const dr = data[i] - p.r, dg = data[i + 1] - p.g, db = data[i + 2] - p.b
    const da = Math.max(0, p.a - data[i + 3])
    sum += p.a * Math.max(dr * dr + dg * dg + db * db, 3 * da * da)
    if (sum >= cutoff) break
  }
  return sum
}

/** 同尺寸匹配。x、y 是整幅图中的左上角，只有 found 为真时才能使用坐标。 */
export function matchTemplate(imagePath, templatePath, options = {}) {
  const { threshold = 0.96, region } = options
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError('threshold 必须是 0 至 1 的数值')
  }
  const image = readPng(imagePath, '截图', 10_000_000)
  const template = readPng(templatePath, '模板', 65_536)
  const { width, height } = template
  const box = region === undefined ? { x: 0, y: 0, width: image.width, height: image.height } : region
  if (!box || ![box.x, box.y, box.width, box.height].every(Number.isSafeInteger) ||
      box.x < 0 || box.y < 0 || box.width < 1 || box.height < 1 ||
      box.x + box.width > image.width || box.y + box.height > image.height) {
    throw new RangeError('region 必须是截图内的整数矩形')
  }
  const pixels = visiblePixels(template, image.width)
  const cols = box.width - width + 1, rows = box.height - height + 1
  if (cols < 1 || rows < 1) return { found: false, score: 0, x: -1, y: -1, width, height }

  const budget = Math.floor(MAX_COMPARISONS / (cols * rows))
  const coarse = pixels.length > budget
  const points = coarse ? anchors(pixels, Math.min(128, budget)) : pixels
  // 小图精确搜索。大图按最多 20 × 20 个分区保留候选，再逐像素复核。
  const tileW = Math.ceil(cols / 20), tileH = Math.ceil(rows / 20)
  const best = new Float64Array(coarse ? 400 : 1).fill(Infinity)
  const positions = new Int32Array(best.length).fill(-1)
  for (let y = 0; y < rows; y++) {
    const row = (y + box.y) * image.width + box.x
    const tileRow = Math.floor(y / tileH) * 20
    for (let x = 0; x < cols; x++) {
      const index = coarse ? tileRow + Math.floor(x / tileW) : 0
      if (best[index] === 0) continue
      const error = distance(image.data, 4 * (row + x), points, best[index])
      if (error < best[index]) {
        best[index] = error
        positions[index] = row + x
      }
    }
  }
  let minimum = Infinity, pos = -1
  for (const candidate of positions) {
    if (candidate < 0) continue
    const error = distance(image.data, candidate * 4, pixels, minimum + 1)
    if (error < minimum || (error === minimum && candidate < pos)) {
      minimum = error
      pos = candidate
    }
  }
  const weight = pixels.reduce((sum, p) => sum + p.a, 0)
  const score = 1 - Math.sqrt(minimum / (3 * weight)) / 255
  return { found: score >= threshold, score, x: pos % image.width, y: Math.floor(pos / image.width), width, height }
}
