import { existsSync, lstatSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { areas } from './config.mjs'

const labels = { PASS: '通过', FAIL: '未通过', BLOCKED: '阻塞', REVIEW: '待人工验收', NOT_RUN: '未运行' }
const advice = {
  PASS: '本档配置的检查已通过。请核对实际覆盖范围和未运行项。',
  FAIL: '保留首次失败证据，按相同条件复现，修复后复跑相关用例和本档检查。',
  BLOCKED: '请补齐未接入的检查或运行条件。其他已执行项目的失败仍需处理。',
  REVIEW: '仍有人工验收项。请在本轮 review.md 中记录证据和结论。'
}

function esc(s) {
  return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function measurement(m) {
  const bounds = [m.min != null && '≥ ' + m.min, m.max != null && '≤ ' + m.max].filter(Boolean).join(' 且 ')
  return `<li class="${m.pass ? 'PASS' : 'FAIL'}"><b>${esc(m.name)}</b>
    ${m.value} ${esc(m.unit ?? '')}　要求 ${bounds}　${m.pass ? '达标' : '超限'}</li>`
}

function item(row) {
  return `<article class="${row.status}">
    <div class="label">${labels[row.status]}</div>
    <div class="body"><span>${esc(row.id)} · ${areas[row.area]} · ${row.level}</span>
    <h3>${esc(row.title)}</h3><p>${esc(row.detail)}</p>
    ${row.metrics ? '<ul>' + row.metrics.map(measurement).join('') + '</ul>' : ''}</div>
    <div class="time">${row.durationMs ? row.durationMs + ' ms' : row.status === 'PASS' ? '&lt;1 ms' : '—'}</div>
  </article>`
}

export function html(report) {
  const { results, status, project, level } = report
  const counts = Object.keys(labels).map(s =>
    `<div class="${s}"><strong>${results.filter(r => r.status === s).length}</strong> ${labels[s]}</div>`)
  const active = results.filter(r => r.status !== 'NOT_RUN')
  const later = results.filter(r => r.status === 'NOT_RUN')
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(project)} · ${level} · ${labels[status]}</title>
<style>
*{box-sizing:border-box}body{background:#f3f6f8;color:#153147;margin:0;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}
main{max-width:970px;margin:auto;padding:40px 24px;overflow-wrap:anywhere}header{background:#102d40;color:white;padding:30px;border-radius:16px}
header>span{color:#8de3d4;font:600 14px monospace;letter-spacing:.08em}h1{font-size:clamp(24px,4vw,32px);line-height:1.3;margin:12px 0}
p{margin:4px 0}h2{font-size:18px;margin:28px 0 12px}h3{font-size:17px;margin:2px 0}
section{display:flex;flex-wrap:wrap;gap:12px;margin:16px 0}section>div{padding:12px 18px;background:white;border-radius:12px;flex:1;min-width:120px;color:var(--color)}
strong{font-size:26px;display:block;line-height:1.3}article{display:grid;grid-template-columns:108px minmax(0,1fr) 90px;gap:14px;background:white;border:1px solid #dae4eb;border-radius:12px;padding:18px 20px;margin-bottom:10px;break-inside:avoid}
.label,li{color:var(--color)}.label{font-weight:650}.body span,.time,footer{font-size:13px;color:#486174}.time{text-align:right}
.PASS{--color:#006b51}.FAIL{--color:#b12834}.REVIEW{--color:#5944ae}.BLOCKED{--color:#924800}.NOT_RUN{--color:#556577}
ul{padding:10px 15px;list-style:none;background:#f4f8f9;border-radius:8px;margin:10px 0 0}li{margin:4px 0}
footer{margin:26px 0 0;border-top:1px solid #cad7de;padding-top:12px}code{font-size:13px}
@media(max-width:620px){main{padding:18px 12px}header{padding:20px}h1 span{display:block;font-size:.85em;margin-top:7px;color:#8de3d4}h1 i{display:none}section{gap:6px}article{grid-template-columns:1fr auto;gap:4px 8px;padding:14px}.body{grid-area:2/1/3/3}.time{grid-area:1/2}section>div{padding:9px;min-width:92px}}
@media print{header{background:white;color:#102d40;border:1px solid}header>span{color:#006b51}main{padding:0}}
</style></head><body><main>
<header><span>AI QA　/　${level.toUpperCase()}　/　${status}</span>
<h1>${esc(project)}<i> · </i><span>${labels[status]}</span></h1><p>${esc(report.summary ?? advice[status])}</p></header>
<section aria-label="检查项计数">${counts.join('')}</section>
<h2>${level === 'ui' ? '界面测试' : '本档检查'} · ${active.length} 项</h2>
${active.map(item).join('')}
${later.length ? '<h2>未运行 · ' + later.length + ' 项</h2>' + later.map(item).join('') : ''}
<footer><p>${report.startedAt} 至 ${report.finishedAt}（UTC） · ${esc(report.platform)} · Node ${esc(report.node)}</p>
${level === 'ui' ? '<p>按步骤计数。总耗时包含环境准备和关闭。步骤耗时包含自动化操作开销。</p>' :
  `<p>Git HEAD（不含未提交变更信息）　<code>${esc(report.head ?? '无记录')}</code></p>
<p>配置 SHA-256　<code>${esc(report.configHash)}</code></p>
<p>计数单位为检查项。右侧耗时含进程启动，业务延迟以单独的指标为准。报告未收录命令和原始日志。</p>`}</footer>
</main></body></html>`
}

export function saveReport(root, report) {
  const base = join(root, '.qa-reports')
  if (!existsSync(base)) mkdirSync(base, { recursive: true })
  const stat = lstatSync(base)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('报告目录须为普通目录')
  try {
    writeFileSync(join(base, '.gitignore'), '*\n', { flag: 'wx' })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  const dir = mkdtempSync(join(base, report.startedAt.replaceAll(':', '-') + '-' + report.level + '-'))
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  writeFileSync(join(dir, 'report.html'), html(report))
  const reviews = report.results.filter(r => r.status === 'REVIEW')
  if (reviews.length) {
    const lines = ['# 人工验收记录', '', '本记录仅对应同目录下的运行报告。保留原始结果，在项目的发布流程中完成签署。',
      '', '运行时间 ' + report.startedAt, 'Git HEAD ' + (report.head ?? '未记录，请补充版本'),
      '配置 SHA-256 ' + report.configHash, '构建或制品标识 ____', '']
    for (const r of reviews) {
      lines.push('## ' + r.id, '', '    ' + r.title, '    ' + r.detail, '',
        '- 验收人、日期与平台 ____', '- 实际结果与脱敏证据位置 ____',
        '- 结论（待验收 / 通过 / 不通过）____', '- 剩余风险与跟进人 ____', '')
    }
    writeFileSync(join(dir, 'review.md'), lines.join('\n'))
  }
  return dir
}
