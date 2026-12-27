import { html } from '../lib/report.mjs'

const titles = {
  tree:'读取控件树', fill:'填写测试数据', click:'点击唯一匹配的控件', press:'发送按键',
  expect:'核对目标控件', layout:'检查水平溢出', errors:'检查页面错误',
  ocr:'识别画面文字', image:'定位图像模板', capture:'保存测试画面'
}

function describe(s) {
  if (!s) return '前序检查未完成，已停止操作。'
  if (s.status === 'BLOCKED') return '检查目标状态和执行环境。'
  if (s.reason) return s.reason
  switch (s.action) {
    case 'tree': return `读取到 ${s.count} 个节点。`
    case 'ocr': return `${s.language} · 共识别 ${s.lines} 行，匹配预期文字 ${s.matches} 行，要求恰好 1 行。`
    case 'layout': return `页面水平溢出 ${s.overflow} px。`
    case 'image': return `匹配分数 ${s.score.toFixed(4)}，要求 ≥ ${s.threshold}。` +
      (s.status === 'PASS' ? `位置 (${s.x}, ${s.y})，大小 ${s.width} × ${s.height} px。` : '')
    case 'errors': return `脚本异常 ${s.js}，控制台错误 ${s.console}，HTTP 错误 ${s.http}。`
    case 'expect': return s.status === 'PASS' ? '界面符合预期。' : '未找到唯一匹配的目标。'
    default: return s.status === 'PASS' ? '操作已执行。' : '操作未完成。'
  }
}

export function renderUI(report, steps) {
  return html({
    ...report, level:'ui', project: report.id + ' · ' + report.kind,
    platform: process.platform + ' ' + process.arch, node:process.version,
    finishedAt: new Date().toISOString(),
    summary: `已尝试 ${report.steps.length} / ${steps.length} 步，耗时 ${report.elapsedMs} ms。` +
      (report.reason || (report.status === 'PASS' ? '全部预定步骤完成。' : '检查未通过，已停止后续操作。')),
    results: steps.map(({action}, i) => {
      const s = report.steps[i]
      return { id: '步骤 ' + (i + 1), title: titles[action], level: action,
        area: ['tree','layout','ocr','image'].includes(action) ? 'usability' :
          action === 'errors' ? 'reliability' : 'functional',
        status: s?.status ?? 'NOT_RUN', detail: describe(s), durationMs: s?.durationMs }
    })
  })
}
