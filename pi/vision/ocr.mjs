import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const script = fileURLToPath(new URL('./ocr.ps1', import.meta.url))

/** 只识别调用方提供的本地 PNG。行坐标以输入图像左上角为原点，单位为像素。 */
export async function recognize(imagePath, language) {
  if (process.platform !== 'win32') throw new Error('本地 OCR 需要 Windows.Media.Ocr')
  if (language != null && (typeof language !== 'string' || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language))) {
    throw new Error('OCR 语言标签无效，请使用 zh-Hans 或 en-US 等标签')
  }
  const localDrive = /^[a-z]:[\\/]/i
  if (typeof imagePath !== 'string' || !imagePath || !localDrive.test(resolve(imagePath))) {
    throw new Error('OCR 只接受本地 PNG 文件')
  }
  const path = await realpath(imagePath).catch(() => null)
  if (!path || !localDrive.test(path) || !(await stat(path)).isFile()) {
    throw new Error('OCR 输入不可用，请检查本地 PNG 文件路径')
  }
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const args = ['-NoProfile', '-NonInteractive', '-File', script, '-ImagePath', path]
  if (language) args.push('-Language', language)
  let result
  try {
    const { stdout } = await run(powershell, args, {
      windowsHide: true, timeout: 30_000, maxBuffer: 4 * 1024 * 1024
    })
    result = JSON.parse(stdout)
  } catch (error) {
    if (error.killed) throw new Error('Windows OCR 超时（30 秒）')
    throw new Error('无法运行本地 OCR，请检查 Windows PowerShell 5.1 和脚本执行权限')
  }
  if (result.error === 'language') {
    throw new Error('当前 Windows 无法使用该 OCR 语言，可用语言为 ' + (result.available.join('、') || '无'))
  }
  if (result.error === 'size') throw new Error('OCR 图片过大，单边像素上限为 ' + result.limit)
  if (result.error === 'image') throw new Error('OCR 无法读取输入，请提供有效的本地 PNG 文件')
  if (result.error || !result.language || !Array.isArray(result.lines)) {
    throw new Error('Windows.Media.Ocr 识别失败，请检查系统 OCR 组件和语言包')
  }
  // WinRT 在相邻汉字之间会自动插入空格，影响按控件文字精确匹配。
  for (const line of result.lines) {
    line.text = line.text.replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, '$1')
  }
  return result
}
