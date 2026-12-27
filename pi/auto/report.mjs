const statuses = {
  PASS:'通过', FAIL:'未通过', BLOCKED:'阻塞', REVIEW:'待复核',
  RECORDED:'已录制', OFF:'未启用', NOT_RUN:'未执行', UNKNOWN:'未判定'
}
const profiles = { novice:'新手', expert:'熟练用户', keyboard:'键盘', mobile:'触屏' }
const kinds = { page:'页面健康', required:'必填项', input:'输入验证', focus:'键盘焦点',
  activate:'控件交互', keyboard:'按键操作', native:'原生控件', history:'历史回归' }
const actions = {
  tree:'读取控件树', layout:'检查布局', errors:'检查页面错误', expect:'核对控件', fill:'填写',
  click:'点击', press:'按键', toggle:'核对选中状态', expanded:'核对展开状态', checkValue:'核对输入',
  focused:'核对焦点', nativeValid:'核对必填校验', feedback:'核对状态反馈变化', ocr:'文字识别', image:'图像识别', capture:'记录画面'
}
const causes = {
  'no-observable-result':'操作后没有可独立核对的结果', 'timeout':'执行超时', 'aborted':'执行已取消',
  'blocked':'执行阻塞', 'exception':'运行异常', 'invalid-result':'结果格式不完整',
  'nonzero-exit':'进程异常退出', 'failures':'失败次数超出预算', latency:'耗时超出预算',
  'runner-rss-growth':'执行器常驻内存增量超限', 'target-heap-growth':'目标堆内存增量超限',
  'insufficient-heap-samples':'目标堆内存样本不足', '控件不唯一':'控件不唯一',
  '控件缺失或不可见':'控件缺失或不可见', '当前为只读模式':'当前为只读模式'
}
const str = v => typeof v === 'string' || typeof v === 'number' ? String(v) : '—'
const esc = v => str(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'",'&#39;')
const label = (map, key, fallback) => typeof key === 'string' && Object.hasOwn(map,key) ? map[key] : fallback
const status = v => typeof v === 'string' && Object.hasOwn(statuses,v) ? v : 'UNKNOWN'
const badge = v => `<span class="tag ${status(v)}">${statuses[status(v)]}</span>`
const array = v => Array.isArray(v) ? v : []
const count = v => Array.isArray(v) ? v.length : Number.isSafeInteger(v) && v >= 0 ? v : '—'
const ms = v => Number.isFinite(v) && v >= 0 ? (v >= 1000 ? (v/1000).toFixed(2) + ' s' : Math.round(v) + ' ms') : '—'
const size = v => Number.isFinite(v) ? (v/1048576).toFixed(2) + ' MiB' : '未采集'
const metric = (name, value) => `<div><dt>${name}</dt><dd>${esc(value)}</dd></div>`

// 未知异常可能含页面内容、表单值或脚本，报告只翻译约定的原因码。
function cause(reason) {
  if (!reason) return ''
  const step = typeof reason === 'string' && /^(failed|action)-([A-Za-z]+)$/.exec(reason)
  return step ? label(actions,step[2],'步骤') + '未完成' : label(causes,reason,'请核对本轮本地执行记录')
}

function resultRow(r) {
  const repairs = array(r.repairs).length
  const labels = [
    label(profiles,r.profile,esc(r.profile)), esc(r.device), ms(r.durationMs),
    r.probeStatus && '初探' + statuses[status(r.probeStatus)], r.learned && '学习所得',
    repairs && '调整定位器 ' + repairs + ' 次，请复核'
  ].filter(v => v && v !== '—')
  const detail = [Number.isInteger(r.step) && '第 ' + r.step + ' 步', cause(r.reason)].filter(Boolean)
  const sequence = array(r.steps).map((s,i) => {
    const text = label(actions,typeof s === 'string' ? s : s?.action,'其他操作')
    return i+1 === r.step ? `<b>${text}</b>` : text
  })
  return `<article><div>${badge(r.status)}</div><div><h3>${label(kinds,r.kind,'自动检查')} <code>${esc(r.id)}</code></h3>
    <p class="meta">${labels.join(' · ')}</p>
    ${detail.length ? '<p class="issue">' + detail.join(' · ') + '</p>' : ''}
    ${sequence.length ? '<p class="flow">计划步骤　' + sequence.join(' → ') + '</p>' : ''}</div></article>`
}

function imageLink(path, name) {
  if (typeof path !== 'string' || /^(?:[a-z][\w+.-]+:|[\\/]{2})/i.test(path) ||
      path.split(/[\\/]/).includes('..')) return ''
  const file = path.split(/[\\/]/).at(-1)
  return /^[a-z0-9][a-z0-9_.-]{0,155}\.png$/i.test(file) && !file.includes('..')
    ? `<a href="./${file}">${name}</a>` : ''
}

function visualBlock(info) {
  const results = (Array.isArray(info) ? info : [info]).filter(v => v && v.status !== 'OFF')
  if (!results.length) return ''
  return `<section><h2>视觉回归</h2>${results.map(v => {
    const description = v.sizeMismatch ? '图像尺寸不一致，无法逐像素对齐' :
      v.status === 'RECORDED' ? '基线已创建，尚未进行回归对比' :
      v.status === 'BLOCKED' ? '请检查基线、图片和本轮证据目录' :
      Number.isFinite(v.ratio) ? `变化 ${count(v.changed)} / ${count(v.compared)} 像素 · ${(100*v.ratio).toFixed(3)}%` +
        (Number.isFinite(v.maxRatio) ? ' · 上限 ' + (v.maxRatio*100).toFixed(3) + '%' : '') : '缺少可比较的数据'
    return `<article>${badge(v.status)}<div><h3>${description}</h3>${imageLink(v.diffFile,'打开差异图')}
      ${v.status === 'RECORDED' ? '' : imageLink(v.imageFile,'打开本轮截图')}</div></article>`
  }).join('')}</section>`
}

function soakBlock(s) {
  if (!s) return ''
  const issues = array(s.issues).map(cause).filter(Boolean)
  return `<section><h2>持续运行　${badge(s.status)}</h2><dl>
    ${metric('运行轮次',count(s.iterations))}${metric('单轮 P95',ms(s.p95Ms))}
    ${metric('失败',count(s.failures))}${metric('超时',count(s.timeouts))}
    ${metric('执行器 CPU',Number.isFinite(s.runner?.cpuPercent) ? s.runner.cpuPercent + '%' : '未采集')}
    ${metric('执行器 RSS 峰值',size(s.runner?.rss?.peakBytes))}
    ${metric('目标堆内存增量',size(s.target?.heap?.growthBytes))}
    ${metric('堆内存样本',count(s.target?.heap?.samples))}
  </dl><p class="meta">P95 统计整轮执行耗时。执行器的 CPU 和常驻内存只反映测试进程。</p>
  ${issues.length ? '<p class="issue">'+issues.join(' · ')+'</p>' : ''}</section>`
}

const css = `
*{box-sizing:border-box}body{margin:0;background:#f3f6f8;color:#183549;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}
main{max-width:990px;margin:auto;padding:32px 20px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
header{padding:28px;border-radius:18px;color:white;background:#102e40}header>div,h3{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header>div{justify-content:space-between;color:#9be3d0;font-size:13px;letter-spacing:.07em}header p{color:#d1e4eb}
h1{font-size:clamp(24px,4vw,34px);line-height:1.35;margin:16px 0 8px}p{margin:5px 0}
h2{font-size:19px;margin:0 0 12px}h3{font-size:16px;margin:0}code{font:13px monospace;color:#4e6574}
section{margin-top:24px}dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(122px,1fr));gap:10px;margin:14px 0}
dl>div,article{border:1px solid #dfe7ec;border-radius:12px;background:white;padding:15px}
dt,.meta,footer{font-size:13px;color:#476173}dd{margin:4px 0 0;font-weight:660;font-size:21px}
article{display:grid;grid-template-columns:105px 1fr;gap:8px;margin:10px 0;align-items:start;break-inside:avoid}
.tag{display:inline-block;justify-self:start;padding:3px 10px;color:#42586b;background:#e5edf2;border-radius:6px;font-size:14px;font-weight:650}
.PASS{color:#075d4d;background:#d6f6ec}.FAIL,.issue,.flow b{color:#a22137}.FAIL{background:#ffe4e6}
.BLOCKED{color:#8a4208;background:#ffedd5}.REVIEW,.RECORDED{color:#5b369e;background:#ede5ff}
.flow{font-size:14px;color:#32596b}.note{padding:14px 18px;border-left:4px solid #34877c;background:#e4f3ef}
a{color:#08675c;margin-right:16px;text-underline-offset:3px}footer{border-top:1px solid #ccd9e0;padding-top:16px;margin-top:20px}
@media(max-width:560px){main{padding:16px 12px}header{padding:18px}article{display:block}.tag{margin-bottom:6px}dl{grid-template-columns:1fr 1fr}dd{font-size:18px}}
@media print{body,header{background:white}main{padding:0}header,header>div,header p{color:#142c3d}}
`

export function renderReport(report) {
  const rows = array(report.rows).filter(r => r && typeof r === 'object')
  const byStatus = s => rows.filter(r => r.status === s).length
  const action = label({explore:'自主探索',replay:'用例重放',regress:'历史回归',soak:'稳定性检查',
    visual:'视觉回归',record:'创建视觉基线',compare:'视觉回归',matrix:'多设备验证',native:'原生控件探索'}, report.action,'自动化测试')
  const history = report.history
  const showScope = report.states != null || report.edges != null || report.skipped != null || history
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${esc(report.targetId)} · ${action} · ${statuses[status(report.status)]}</title>
<style>${css}</style></head><body><main>
<header><div><span>PI QA　/　${action}　/　${status(report.status)}</span>${badge(report.status)}</div>
<h1>${action} · ${statuses[status(report.status)]}</h1><p>目标 ${esc(report.targetId)}　·　${esc(report.startedAt)}　·　总耗时 ${ms(report.elapsedMs)}</p>
${report.reason ? '<p>'+cause(report.reason)+'</p>' : ''}</header>
${rows.length ? `<dl>${metric('执行记录', rows.length)}${metric('通过',byStatus('PASS'))}${metric('未通过',byStatus('FAIL'))}
${metric('阻塞',byStatus('BLOCKED'))}${metric('待复核',byStatus('REVIEW'))}</dl>` : ''}
${showScope ? `<section><h2>探索与回归范围</h2><dl>
${report.states != null ? metric('发现状态',count(report.states)):''}
${report.edges != null ? metric('状态变化',count(report.edges)):''}
${report.skipped != null ? metric('跳过',count(report.skipped)):''}
${history ? metric('未解决缺陷',count(history.open)) + metric('已修复缺陷',count(history.fixed)):''}
</dl></section>` : ''}
${report.capped ? '<p class="issue">已达到探索上限，仍可能有未执行的路径。</p>' : ''}
${report.patterns?.length ? `<p>根据过去的失败类型追加了 ${report.patterns.length} 项可迁移检查。</p>` : ''}
${rows.length ? '<p class="note">自动学习到的行为可用于检查后续版本是否一致。业务正确性仍需独立需求或人工验收。定位器变化应先复核，再纳入回归用例。</p>' : ''}
${visualBlock(report.visual)}${soakBlock(report.soak)}
${rows.length ? '<section><h2>执行明细</h2>' + rows.map(resultRow).join('') + '</section>' :
  '<p class="meta">本轮没有逐项用例记录。</p>'}
<footer><a href="./report.json">结果数据</a>${rows.length ? '<a href="./suite.json">用例文件</a>' : ''}
<p>相同用例在不同环境的执行分别计数。页面省略控件原文与输入内容。共享底层文件前请核对数据范围。</p></footer>
</main></body></html>`
}
