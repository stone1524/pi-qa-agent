import { messages } from './messages.mjs'

const statuses = {
  PASS:'通过', FAIL:'未通过', BLOCKED:'阻塞', REVIEW:'待复核',
  RECORDED:'已录制', OFF:'未启用', NOT_RUN:'未执行', UNKNOWN:'未判定'
}
const profiles = { novice:'新手', expert:'熟练用户', keyboard:'键盘', mobile:'触屏' }
const changes = {new:'首次失败',ongoing:'持续失败',reopened:'修复后重开',fixed:'本轮修复',duplicate:'同一失败重复命中',untracked:'未入历史库',inconsistent:'同轮结果不一致'}
const diagnostics = {
  'state-mismatch':'状态未达到预期', 'option-missing':'预期选项缺失',
  'focus-unreached':'按下 15 次 Tab 后控件仍未获得焦点',
  'feedback-unchanged':'等待结束时未观察到新的状态反馈', 'layout-overflow':'页面宽度超出容差',
  missing:'未找到控件', unavailable:'控件不可用或已被过滤', ambiguous:'匹配多个控件',
  'identity-changed':'控件身份发生变化', unsupported:'当前控件不支持这一步', 'action-error':'浏览器未能完成操作',
  'action-timeout':'浏览器操作超时，请检查遮挡、加载状态或并发负载', 'page-closed':'页面在执行期间关闭',
  updating:'页面仍标有 aria-busy'
}
const diagnosticText = code=>label(diagnostics,code,'')
const kinds = { page:'页面健康', probe:'初探独立失败', accessibility:'无障碍检查', required:'必填项', input:'输入验证', focus:'键盘焦点',
  activate:'控件交互', keyboard:'按键操作', choice:'下拉选择', native:'原生控件', history:'历史回归', regression:'历史缺陷复验' }
const actions = {
  tree:'读取控件树', layout:'检查布局', errors:'检查页面错误', accessibility:'无障碍检查', expect:'核对控件', fill:'填写',
  click:'点击', press:'按键', toggle:'核对选中状态', expanded:'核对展开状态', checkValue:'核对输入',
  selected:'核对选项卡', pressed:'核对按下状态',
  choose:'选择选项', checkChoice:'核对下拉选项', empty:'清空必填项',
  focused:'核对焦点', nativeValid:'核对必填校验', feedback:'核对状态反馈变化', ocr:'文字识别', image:'图像识别', capture:'记录画面'
}
const causes = {
  'page-updating':'等待结束时页面仍在更新，请复核加载状态',
  'failed-accessibility':'检测到无障碍违规',
  'accessibility-review':'存在需要人工复核的无障碍项目，或没有可判定的规则',
  'accessibility-unavailable':'无障碍扫描未完成，请核对页面加载和本地 axe-core 依赖',
  'failed-during-discovery':'初探未通过，保留首次失败',
  'discovery-blocked':'初探受阻，请检查测试环境后重新探索',
  'concurrent-failure':'本轮开始后有其他任务记录了新失败，保留未解决状态，请再次复验',
  'concurrent-untracked':'并行任务观察到失败但未能完整入库，请核对该任务报告并独立复验',
  'concurrent-exit':'相关并行进程异常退出，未能核实最终结果，请核对历史并独立复验',
  'verification-pending':'同一路径仍有并行复验未确认，保留原记录，请稍后独立复验',
  'verification-unavailable':'并行复验信息读写失败，请核对本机目录和缺陷历史后独立复验',
  'conflicting-evidence':'同轮其他用例在相同步骤失败，保留原缺陷，请独立复验',
  'incomplete-verification':'本轮复验未完整结束，原缺陷仍需独立复验',
  'history-write-failed':'历史写入失败，请核对本轮报告后复验',
  'adapter-unavailable':'执行器不可用，请检查浏览器或专用测试设备',
  'unknown-device':'历史设备未登记，请核对设备名称',
  'viewport-changed':'历史视口、触摸设置或浏览器通道发生变化，请恢复原配置后复验',
  'identity-unverified':'缺少控件身份记录，已暂停历史操作',
  'locator-changed':'控件定位器变化，请核对本轮套件',
  'no-observable-result':'操作后没有可独立核对的结果', 'timeout':'执行超时', 'aborted':'执行已取消',
  'blocked':'执行阻塞', 'exception':'运行异常', 'invalid-result':'结果格式不完整',
  'nonzero-exit':'进程异常退出', 'failures':'失败次数超出预算', latency:'耗时超出预算',
  'runner-rss-growth':'执行器常驻内存增量超限', 'target-heap-growth':'目标堆内存增量超限',
  'insufficient-heap-samples':'目标堆内存样本不足', '控件不唯一':'控件不唯一',
  '控件缺失或不可见':'控件缺失或不可见', '当前为只读模式':'当前为只读模式'
}
// 只允许来自执行器的固定说明，页面原文、模型输出和底层错误均不插入报告。
const notices = new Set([
  ...Object.values(messages),
  '仅运行了页面通用断言，没有可自动交互的控件','暂无可复验的历史用例','未找到可执行检查',
  '控件身份发生变化','导航控件身份发生变化，已停止操作','控件身份记录无效',
  '基线缺失，请核对版本和设备后显式录制','文件已存在，拒绝覆盖基线或测试证据',
  '执行已取消','没有发现可安全定位的唯一控件','需要明确登记的专用测试应用',
  '未能确认目标应用或操作状态，请复核测试环境','无法完成测试，请检查目标、浏览器、依赖和进程状态',
  '操作后未观察到可复验的新控件，需人工判断','缺陷记录损坏或步骤已变化，已阻止重放',
  '回归模式文件格式不正确','仅支持本机测试站点','启动失败，请检查参数和测试环境'
])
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
const timestamp = value => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
  ? value.slice(0,19).replace('T',' ')+' UTC' : '—'
const metric = (name, value) => `<div><dt>${name}</dt><dd>${esc(value)}</dd></div>`

// 未知异常可能含页面内容、表单值或脚本，报告只翻译约定的原因码。
function cause(reason,fallback='请核对本轮本地执行记录') {
  if (!reason) return ''
  if (notices.has(reason)) return reason
  const step = typeof reason === 'string' && /^(failed|action)-([A-Za-z]+)$/.exec(reason)
  return label(causes,reason,step ? label(actions,step[2],'步骤') + '未完成' : fallback)
}

function observed(e) {
  if (!e) return ''
  if (Number.isSafeInteger(e.overflowPx)) return '横向溢出 '+count(e.overflowPx)+' px'
  return [['js','脚本异常'],['console','控制台错误'],['http','HTTP 错误']]
    .filter(([k])=>Number.isSafeInteger(e[k]) && e[k]>0)
    .map(([k,label])=>label+' '+e[k]).join(' · ')
}

function changeSummary(data) {
  const items=Object.entries(changes).filter(([key])=>Number.isSafeInteger(data.changes?.[key]) && data.changes[key]>0)
  const parts=items.map(([key,name])=>name+' '+data.changes[key])
  if (data.counts?.FAIL>0 && Number.isSafeInteger(data.recordedFailures))
    parts.unshift(count(data.counts.FAIL)+' 次失败执行，计入 '+count(data.recordedFailures)+' 条缺陷')
  return parts.join(' · ')
}

function stateText({action,state}) {
  if (typeof state?.expected!=='boolean' || typeof state.actual!=='boolean') return ''
  const word=label({toggle:'选中',selected:'选中',pressed:'按下',expanded:'展开'},action,'')
  if (!word) return ''
  const value=v=>v?word:'未'+word
  return '预期 '+value(state.expected)+'，实际 '+value(state.actual)
}

function timeline(phase,items) {
  if (!array(items).length) return ''
  const entries=items.map(e=>{
    const detail=[label(actions,e?.action,'其他操作'),ms(e?.durationMs),
      e?.reads>0 && '观察 '+count(e.reads)+' 次',stateText(e??{}),diagnosticText(e?.diagnostic)].filter(Boolean)
    return `<li>${badge(e?.status)} ${detail.join(' · ')}</li>`
  })
  return `<details class="timeline"><summary>${phase}时间线 · ${items.length} 步</summary><ol>${entries.join('')}</ol></details>`
}

const guidance = {
  'button-name':'给按钮提供可访问名称', 'link-name':'给链接提供可访问名称',
  'image-alt':'为图片提供恰当的替代文本', label:'关联表单控件和标签',
  'select-name':'给下拉框提供可访问名称', 'aria-input-field-name':'为输入控件提供可访问名称',
  'color-contrast':'核对前景色与背景色的对比度', 'document-title':'设置描述页面用途的标题',
  'html-has-lang':'声明页面语言', 'target-size':'核对点击区域的大小和间距',
  'aria-valid-attr-value':'核对 ARIA 属性值', 'aria-required-attr':'补齐角色必需的 ARIA 属性',
  'aria-hidden-focus':'检查隐藏区域内的可聚焦控件', 'aria-command-name':'为操作控件提供可访问名称'
}
const ruleId=value=>typeof value==='string' && /^[a-z][a-z0-9-]{0,63}$/.test(value)?value:'unknown'
function auditDetails(data) {
  if (!data) return ''
  const severity={critical:'极高',serious:'高',moderate:'中',minor:'低'}
  const list=(items,title)=>array(items).map(rule=>{
    const id=ruleId(rule.id)
    const detail=[title, id, label(guidance,id,''),label(severity,rule.impact,''),count(rule.nodes)+' 处'].filter(Boolean)
    return `<li>${detail.join(' · ')}</li>`
  }).join('')
  const items=list(data.violations,'违规')+list(data.incomplete,'人工复核')
  return `<p class="meta">本页通过 ${count(data.passedRules)} 项适用规则</p>${items?'<ul>'+items+'</ul>':''}`
}

function auditLine(a) {
  if (!a) return ''
  return ['无障碍扫描 '+count(a.scans)+' / '+count(a.planned),
    a.planned>a.scans && '未扫描 '+count(a.planned-a.scans),
    '违规 '+count(a.violations)+' 处','人工复核 '+count(a.incomplete)+' 处',
    a.violations>0 && '不同规则与定位组合 '+count(a.uniqueViolations),
    array(a.rules).slice(0,5).map(ruleId).join('、')].filter(Boolean).join(' · ')
}

function triageBlock(report,issues) {
  const groups=array(report.failureGroups)
  const summary=changeSummary(report)
  if (!summary && !groups.length) return ''
  const first=new Map()
  for (const [i,row] of issues.entries()) if (!first.has(row.group)) first.set(row.group,i+1)
  const links=groups.map(group=>{
    const index=first.get(group.id)
    const title=[cause(group.reason),diagnosticText(group.diagnostic)].filter(Boolean).join(' · ')
    const name=index?`<a href="#case-${index}">${title||'查看首条失败'}</a>`:title
    return `<li>${name} <span class="meta">${count(group.count)} 项 · ${count(group.devices)} 台设备</span></li>`
  })
  return `<section class="triage"><h2>${groups.length?'失败分组 · '+groups.length+' 组':'缺陷变化'}</h2>
    <p>${summary}</p>${links.length?'<ol>'+links.join('')+'</ol><p class="meta">相同的失败步骤与症状归为一组。点击可查看首条记录，具体原因仍需核实。</p>':''}
    ${report.history?.open>0?'<p>修复后用 <code>/qa retest 目标</code> 复验尚未解决的缺陷。</p>':''}</section>`
}

function screenText(screen) {
  if (!screen) return ''
  const channel=label({chrome:'Chrome',chromium:'Chromium',msedge:'Edge'},screen.channel,'')
  return [channel,count(screen.width)+' × '+count(screen.height),screen.touch?'触屏':'非触屏'].filter(Boolean).join(' ')
}
export function issueText(r) {
  const other=r.interruption
  const phase=other?.phase==='probe'?'初探':'复跑'
  return [Number.isInteger(r.step) && '第 ' + r.step + ' 步', cause(r.reason),diagnosticText(r.diagnostic), observed(r.evidence),
    other?.phase!=='probe' && r.probeReason && r.probeReason!==r.reason && '初探 ' + cause(r.probeReason),
    other && phase+(Number.isInteger(other.step)?'第 '+other.step+' 步':'')+'受阻',
    other && (diagnosticText(other.diagnostic)||cause(other.reason)),
    r.change==='duplicate' && '与同轮相同路径的失败合并计数',
    r.persistenceError && r.reason!=='history-write-failed' && cause('history-write-failed'),
    r.lockCleanupError && messages.lockCleanup,
    r.expectedScreen && '原环境 '+screenText(r.expectedScreen)].filter(Boolean).join(' · ')
}

function resultRow(r,index) {
  const repairs = array(r.repairs).length
  const suggestions = array(r.suggestions).length
  const labels = [
    label(profiles,r.profile,esc(r.profile)), esc(r.device),screenText(r.screen), ms(r.durationMs),label(changes,r.change,''),
    r.historyCaseId && '历史用例 '+esc(r.historyCaseId),r.duplicateOf && '同轮用例 '+esc(r.duplicateOf),
    r.sourceCaseId && '来源用例 '+esc(r.sourceCaseId),
    r.fixedCaseIds?.length>1 && '已复验 '+r.fixedCaseIds.map(esc).join('、'),
    r.inconsistent && changes.inconsistent,
    r.probeStatus && '初探' + statuses[status(r.probeStatus)],
    r.probeRepairs && '初探调整定位器 '+count(r.probeRepairs)+' 次，请复核',
    r.replayStatus && r.probeStatus!==r.replayStatus && '复跑' + statuses[status(r.replayStatus)],
    r.learned && '学习所得', suggestions && '定位建议 ' + suggestions + ' 条，未执行',
    repairs && '调整定位器 ' + repairs + ' 次，请复核'
  ].filter(v => v && v !== '—')
  const detail = issueText(r)
  const sequence = array(r.steps).map((s,i) => {
    const text = label(actions,typeof s === 'string' ? s : s?.action,'其他操作')
    return i+1 === r.step ? `<b>${text}</b>` : text
  })
  return `<article${r.status!=='PASS'?' id="case-'+(index+1)+'"':''}><div>${badge(r.status)}</div><div><h3>${label(kinds,r.kind,'自动检查')} <code>${esc(r.id)}</code></h3>
    <p class="meta">${labels.join(' · ')}</p>
    ${detail ? '<p class="issue">' + esc(detail) + '</p>' : ''}
    ${sequence.length ? '<p class="flow">计划步骤　' + sequence.join(' → ') + '</p>' : ''}
    ${auditDetails(r.accessibility)}${timeline('初探',r.probeTimeline)}${timeline('复跑',r.timeline)}</div></article>`
}

function coverageNote(report) {
  const c=report.coverage
  if (!c) return report.capped?'已达到探索上限，仍可能有未执行的路径。':''
  const {cases,depth,steps}=c.limits??{}
  const reasons=[cases && '用例预算 '+count(cases),depth && '深度限制 '+count(depth),
    steps && '步数限制 '+count(steps)].filter(Boolean)
  return [c.remaining && '已发现的动作中有 '+count(c.remaining)+' 个未尝试',
    reasons.join(' · '), c.truncated && '控件树已截断，实际范围可能更大',
    c.busy && '部分区域仍在加载，探索范围不完整'].filter(Boolean).join(' · ')
}

// Pi 斜杠命令使用简短的本地摘要，qa_auto 工具仍返回完整的结构化结果。
export function formatSummary(data) {
  const lines=[]
  if (Array.isArray(data.history)) {
    const open=data.history.filter(h=>h.state==='open')
    lines.push('历史缺陷 · 未解决 '+open.length+' · 已修复 '+(data.history.length-open.length))
    const recent=[...open,...data.history.filter(h=>h.state==='fixed')]
    for (const item of recent.slice(0,5))
      lines.push([item.state==='open'?'未解决':'已修复',item.caseId,item.profile,
        Number.isInteger(item.failedStep) && '第 '+item.failedStep+' 步',cause(item.reason)].filter(Boolean).join(' · '))
    if (recent.length>5) lines.push('另有 '+(recent.length-5)+' 条记录')
    return lines.join('\n')
  }
  const reason=cause(data.reason,data.file?undefined:'请检查测试目标、配置和本机环境')
  lines.push([status(data.status),reason].filter(Boolean).join(' · '))
  if (data.available!=null) {
    const roles=new Map()
    for (const c of array(data.candidates)) {
      const role=typeof c.role==='string' && /^[a-z]{1,24}$/.test(c.role)?c.role:'other'
      roles.set(role,(roles.get(role)??0)+1)
    }
    lines.push([data.candidates?'可操作 '+count(data.available)+' 个控件':'可复验 '+count(data.available)+' 项',
      data.omitted && '已省略 '+count(data.omitted)+' 个候选',data.truncated && '控件树截断'].filter(Boolean).join(' · '))
    if (roles.size) lines.push([...roles].slice(0,10).map(([role,n])=>role+' × '+n).join(' · '))
  }
  const totals=data.counts
  if (data.generated!=null || data.checks || data.planned)
    lines.push([data.generated!=null && '生成 '+count(data.generated)+' 条用例','执行 '+count(data.executed??data.checks)+' 项',
      totals && '通过 '+count(totals.PASS),totals && '失败 '+count(totals.FAIL),
      totals && '阻塞 '+count(totals.BLOCKED),totals && '待复核 '+count(totals.REVIEW)].filter(Boolean).join(' · '))
  if (data.planned>(data.executed??data.checks)) lines.push('尚有 '+(data.planned-(data.executed??data.checks))+' 项未执行')
  if (data.skipped) lines.push('跳过控件 '+count(data.skipped)+' 次')
  if (data.priorityCount) lines.push('优先复验未解决缺陷 '+count(data.priorityCount)+' 项')
  if (data.separateProbes) lines.push('初探另有独立失败 '+count(data.separateProbes)+' 项')
  lines.push(auditLine(data.accessibility))
  lines.push([data.groupCount && '失败分组 '+count(data.groupCount)+' 组',changeSummary(data)].filter(Boolean).join(' · '))
  if (data.history && (data.history.open || data.changes?.fixed)) lines.push('当前未解决缺陷 '+count(data.history.open)+' 条')
  if (!data.candidates) lines.push(coverageNote(data))
  const issue=array(data.issues).find(r=>r.status===data.status)??data.issues?.[0]
  if (issue) lines.push([issue.id,issue.device,label(profiles,issue.profile,''),
    issueText(issue),array(issue.rules).filter(id=>!data.accessibility?.rules?.includes(id)).map(ruleId).join('、'),
    issue.repairs && '定位变化需复核',issue.suggestions && '存在未执行的定位建议'].filter(Boolean).join(' · '))
  if (data.soak) lines.push('长测 '+count(data.soak.iterations)+' 轮 · P95 '+ms(data.soak.p95Ms))
  if (Number.isFinite(data.ratio)) lines.push('画面变化 '+(100*data.ratio).toFixed(3)+'%')
  if (data.elapsedMs!=null) lines.push('耗时 '+ms(data.elapsedMs))
  lines.push(data.file)
  return lines.filter(Boolean).join('\n')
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
  const issues = array(s.issues).map(reason=>cause(reason)).filter(Boolean)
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
header>div{justify-content:space-between;color:#9be3d0;font-size:13px;letter-spacing:.07em}
header p{color:#d1e4eb}.run{display:flex;flex-wrap:wrap;gap:4px 20px;font-size:14px}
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
summary{cursor:pointer;color:#145b63;font-weight:600}summary:hover{text-decoration:underline}
summary:focus-visible,a:focus-visible{outline:3px solid #167567;outline-offset:4px}
.triage{border:1px solid #d5e4e9;border-radius:12px;background:white;padding:16px 20px}
.triage ol, .timeline ol{padding-left:24px;margin:8px 0}.triage li,.timeline li{margin:6px 0}
.triage .meta{display:inline-block}.triage .meta:not(p){white-space:nowrap}
.timeline{font-size:14px;border-top:1px solid #e5edf2;padding-top:8px;margin-top:8px}
.timeline .tag{font-size:12px;padding:2px 7px;margin:0 4px 0 0}
article:target{outline:2px solid #167567;scroll-margin-top:20px}article>div{min-width:0}
a{color:#08675c;margin-right:16px;text-underline-offset:3px}footer{border-top:1px solid #ccd9e0;padding-top:16px;margin-top:20px}
@media(max-width:560px){main{padding:16px 12px}header{padding:18px}article{display:block}.tag{margin-bottom:6px}
dl{grid-template-columns:1fr 1fr}dd{font-size:18px}dl>div{padding:10px 14px}.run{display:grid}
.stats>div:first-child{grid-column:1/-1;display:flex;justify-content:space-between;align-items:center}
.stats>div:first-child dd{margin:0}.triage .meta{display:block}}
@media print{body,header{background:white}main{padding:0}header,header>div,header p{color:#142c3d}}
`

export function renderReport(report) {
  const rows = array(report.rows).filter(r => r && typeof r === 'object')
  const byStatus = s => rows.filter(r => r.status === s).length
  const action = label({explore:'自主探索',replay:'用例重放',regress:'历史回归',retest:'未解决缺陷复验',a11y:'无障碍检查',soak:'稳定性检查',
    visual:'视觉回归',record:'创建视觉基线',compare:'视觉回归',matrix:'多设备验证',native:'原生控件探索'}, report.action,'自动化测试')
  const history = report.history
  const showScope = report.generated != null || report.states != null || report.edges != null || report.skipped != null || history
  const coverage=report.coverage, scopeNote=coverageNote(report)
  const unrun=Number.isInteger(report.planned)?report.planned-(report.executed??rows.length):0
  const issues=rows.filter(r=>r.status!=='PASS'), passed=rows.filter(r=>r.status==='PASS')
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${esc(report.targetId)} · ${action} · ${statuses[status(report.status)]}</title>
<style>${css}</style></head><body><main>
<header><div><span>PI QA　/　${action}　/　${status(report.status)}</span>${badge(report.status)}</div>
<h1>${action} · ${statuses[status(report.status)]}</h1><p class="run"><span>目标 ${esc(report.targetId)}</span><span>${timestamp(report.startedAt)}</span><span>总耗时 ${ms(report.elapsedMs)}</span></p>
${report.reason ? '<p>'+cause(report.reason)+'</p>' : ''}</header>
${rows.length ? `<dl class="stats">${metric('实际执行', count(report.executed??rows.length))}${metric('通过',byStatus('PASS'))}${metric('未通过',byStatus('FAIL'))}
${metric('阻塞',byStatus('BLOCKED'))}${metric('待复核',byStatus('REVIEW'))}</dl>` : ''}
${triageBlock(report,issues)}
${report.accessibility?`<section><h2>无障碍检查</h2><p>${auditLine(report.accessibility)}</p>
<p class="meta">按每次扫描中规则命中的节点累计，同一节点可能重复计数。axe-core 自动检查只覆盖部分 WCAG 要求，仍需人工验证。</p></section>`:''}
${showScope ? `<section><h2>探索与回归范围</h2><dl>
${report.generated != null ? metric('生成用例',count(report.generated)):''}
${report.priorityCount ? metric('优先复验',count(report.priorityCount)):''}
${coverage ? metric('发现动作',count(coverage.discovered))+metric('已尝试',count(coverage.attempted))+metric('未尝试',count(coverage.remaining)):''}
${report.states != null ? metric('发现状态',count(report.states)):''}
${report.edges != null ? metric('状态变化',count(report.edges)):''}
${report.skipped != null ? metric('跳过控件次数',count(report.skipped)):''}
${history ? metric('未解决缺陷',count(history.open)) + metric('已修复缺陷',count(history.fixed)):''}
</dl></section>` : ''}
${scopeNote ? '<p class="issue">'+scopeNote+'</p>' : ''}
${unrun>0?'<p class="issue">尚有 '+unrun+' 项未执行</p>':''}
${report.replayMs!=null?'<p class="meta">'+[report.discoveryMs!=null && '探索 '+ms(report.discoveryMs),
    '复验 '+ms(report.replayMs),report.replayConcurrency>1 && '同设备重放并发上限 '+count(report.replayConcurrency)].filter(Boolean).join(' · ')+'</p>':''}
${report.patterns?.length ? `<p>根据过去的失败类型追加了 ${report.patterns.length} 项可迁移检查。</p>` : ''}
${rows.length ? '<p class="note">自动学习到的行为可用于检查后续版本是否一致。业务正确性仍需独立需求或人工验收。定位器变化应先复核，再纳入回归用例。</p>' : ''}
${visualBlock(report.visual)}${soakBlock(report.soak)}
${rows.length ? '<section><h2>执行明细</h2>' + issues.map(resultRow).join('') +
  (issues.length && passed.length>4?'<details><summary>查看 '+passed.length+' 项通过记录</summary>'+passed.map(resultRow).join('')+'</details>':
    passed.map(resultRow).join('')) + '</section>' :
  '<p class="meta">本轮没有逐项用例记录。</p>'}
<footer><a href="./report.json">结果数据</a>${rows.length && report.suiteAvailable!==false ? '<a href="./suite.json">'+(report.partialSuite?'已恢复的部分用例':'用例文件')+'</a>' : ''}
${report.junit?' <a href="./junit.xml">JUnit XML</a>':''}
<p>相同用例在不同环境的执行分别计数。页面省略控件原文与输入内容。共享底层文件前请核对数据范围。</p></footer>
</main></body></html>`
}
