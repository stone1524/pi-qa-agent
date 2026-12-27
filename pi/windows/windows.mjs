import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./windows.ps1', import.meta.url))
const label = s => typeof s === 'string' && s.trim() && s.length <= 512 && !/[\u0000-\u001f]/u.test(s)
const credential = /password|passcode|credential|windows security|sign[ -]?in|log[ -]?in|密码|密碼|凭据|憑證|登录|登入|验证码|驗證碼|口令/iu
const errors = {
  target: '找不到精确匹配的测试主窗口，或窗口状态已改变',
  blocked: '拒绝系统窗口、对话框、凭证控件或跨进程内容',
  limit: '控件树超过 256 个节点或 32 层深度',
  selector: '需要唯一、可见、可用且支持 InvokePattern 的 Button 控件',
  capture: 'PrintWindow 失败、窗口尺寸异常或 PNG 路径不可用，目标文件须为新文件',
  unavailable: 'Windows UI Automation 不可用或测试应用没有响应',
}

function validateStep(step) {
  if (step?.action === 'tree') return { action: 'tree' }
  if (step?.action === 'click') {
    if ('x' in step || 'y' in step) throw Error('Windows 仅支持控件选择器，不接受坐标')
    if (label(step.id) && step.role === undefined && step.name === undefined && !credential.test(step.id))
      return { action: 'click', id: step.id }
    if (step.id === undefined && step.role === 'Button' && label(step.name) && !credential.test(step.name))
      return { action: 'click', role: 'Button', name: step.name }
    throw Error('需要唯一 id 或 Button 的准确名称，禁止凭证操作')
  }
  if (step?.action === 'capture') {
    const file = step.path
    if (typeof file !== 'string' || !/^[a-z]:[\\/]/i.test(file) || !/\.png$/i.test(file) ||
        /[<>:"|?*\x00-\x1f]/.test(file.slice(2)) || file.split(/[\\/]/).includes('..'))
      throw Error('需要本地绝对 PNG 路径')
    return { action: 'capture', path: win32.normalize(file) }
  }
  throw Error('Windows 仅支持 tree、click、capture')
}

// The target must come from the local project configuration, never from model output.
export async function windowsStep(target, step) {
  const { pid, title } = target ?? {}
  if (!Number.isSafeInteger(pid) || pid <= 4 || pid > 0x7fffffff || !label(title) || credential.test(title))
    throw Error('需要独立测试程序的 PID 和精确窗口标题，禁止系统或凭证窗口')
  const request = { pid, title, step: validateStep(step) }
  if (process.platform !== 'win32') throw Error('此适配器仅支持 Windows')
  const exe = win32.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-File', script]
  // No shell interpolation, no titles/labels on the command line or in error logs.
  const response = await new Promise((resolve, reject) => {
    const child = execFile(exe, args, { windowsHide: true, timeout: 20_000, maxBuffer: 2_097_152 },
      (err, stdout) => {
        if (err) return reject(Error(err.killed ? 'Windows 测试超时，请核实操作结果' : errors.unavailable))
        try { resolve(JSON.parse(stdout)) } catch { reject(Error(errors.unavailable)) }
      })
    child.stdin.on('error', () => reject(Error(errors.unavailable)))
    child.stdin.end(Buffer.from(JSON.stringify(request)).toString('base64') + '\n')
  })
  if (!response?.ok) throw Error(errors[response?.code] ?? errors.unavailable)
  return response.result
}
