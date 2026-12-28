import test from 'node:test'
import assert from 'node:assert/strict'
import { renderReport } from '../auto/report.mjs'

const source = {
  action: 'explore', targetId: 'demo & <trial>', startedAt: '2026-12-27T10:00:00Z', elapsedMs: 2450,
  status: 'REVIEW', states: 3, edges: [{from:'private-edge',to:'private-state'}], skipped:2, capped:true,
  history: { open: 2, fixed: 1 },
  rows: [
    { id:'auto-01', profile:'novice', device:'desktop', kind:'activate', status:'REVIEW', learned:true,
      probeStatus:'PASS', repairs:[{from:'private-before',to:'private-after'}], steps:[
        {action:'fill', value:'private-value',id:'private-id'}, {action:'click',name:'private-button'},
        {action:'expect',name:'private-name',text:'private-text'}
      ] },
    { id:'auto-02', profile:'keyboard', device:'desktop', kind:'focus', status:'FAIL', reason:'failed-focused',
      step:1, steps:[{action:'focused'}] }
  ]
}

test('展示动作、状态、修复次数与范围，排除控件原文及输入', () => {
  const html = renderReport(source)
  for (const text of ['自主探索','demo &amp; &lt;trial&gt;','2.45 s','达到探索上限','状态变化',
    '已修复缺陷','未解决缺陷','初探通过','第 1 步','填写 → 点击 → 核对控件','核对焦点未完成',
    '调整定位器 1 次','业务正确性','./suite.json','./report.json']) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /private-|<script\b|<link\s/i)
})

test('所有数据只作为文字，未知执行异常和未约定的操作不可见', () => {
  const unsafe = '<script>private-driver()</script>'
  const html = renderReport({ ...source, status:unsafe, action:unsafe, reason:unsafe,
    rows:[{id:'<Q> "A" & B', device:'<phone>', profile:"a'b", kind:unsafe,
      status:unsafe, reason:unsafe, steps:[{action:unsafe}], hints:{debug:'private-debug'}}] })
  assert.match(html,/&lt;Q&gt; &quot;A&quot; &amp; B/)
  assert.match(html,/&lt;phone&gt;/)
  assert.match(html,/a&#39;b/)
  assert.doesNotMatch(html, /private-|<script\b|src=|<phone>/i)
})

test('只链接同目录的 PNG basename，不载入远端资源或路径中的其他目录', () => {
  const html = renderReport({ ...source, visual:[
    {status:'FAIL',changed:12,compared:100,ratio:.12,maxRatio:.01,imageFile:'E:/private-path/phone.current.png',
      diffFile:'E:\\private-path\\phone.diff.png'},
    {status:'PASS',imageFile:'https://host/private-remote.png',diffFile:'../private-up.png'},
    {status:'BLOCKED',reason:'private-error',imageFile:'//host/private-file.png',diffFile:'data:image/png,private'},
    {status:'RECORDED',imageFile:'private-base.png'}
  ]})
  assert.match(html,/12\.000%/)
  assert.match(html,/href="\.\/phone.current.png"/)
  assert.match(html,/href="\.\/phone.diff.png"/)
  assert.match(html,/尚未进行回归对比/)
  assert.doesNotMatch(html,/private-|src=|https?:\/\//i)
})

test('长测区区分执行器与目标资源，缺少数据不写为零', () => {
  const html = renderReport({ status:'BLOCKED', action:'soak', targetId:'app', soak:{
    status:'BLOCKED', iterations:4, failures:1, timeouts:1, p95Ms:406,
    runner:{cpuPercent:12.3,rss:{peakBytes:3*1048576}}, target:{heap:null},
    issues:['insufficient-heap-samples','private-token']
  }})
  for (const item of ['406 ms','目标堆内存样本不足','未采集','执行器 CPU','12.3%','3.00 MiB'])
    assert.ok(html.includes(item),item)
  assert.doesNotMatch(html,/private-|undefined|NaN|suite\.json/)
})

test('报告列出预算、分阶段耗时和真实失败原因，原生定位建议不能冒充已修复', () => {
  const html = renderReport({ ...source, generated:2, planned:3, discoveryMs:400, replayMs:1800,
    replayConcurrency:2, coverage:{discovered:5, attempted:2, remaining:3, limits:{cases:1,depth:2,steps:0}},
    rows:[
      {id:'first',status:'FAIL',step:2,probeStatus:'FAIL',probeReason:'failed-toggle',replayStatus:'PASS',
        reason:'failed-during-discovery',steps:['click','toggle']},
      {id:'second',status:'FAIL',step:2,reason:'控件缺失或不可见',suggestions:[{selector:'private-control'}]}
    ]})
  for (const text of ['生成用例','发现动作','未尝试','用例预算 1','深度限制 2','400 ms','1.80 s','重放并发上限',
    '初探未通过','复跑通过','核对选中状态未完成','定位建议 1 条，未执行','尚有 1 项未执行'])
    assert.ok(html.includes(text),text)
  assert.doesNotMatch(html,/调整定位器|private-|<script\b/)
  const empty=renderReport({status:'REVIEW',action:'explore',reason:'仅运行了页面通用断言，没有可自动交互的控件'})
  assert.match(empty,/没有可自动交互的控件/)
  const blocked=renderReport({status:'BLOCKED',action:'replay',reason:'尚未生成这个目标和模式的用例，请先运行 explore'})
  assert.match(blocked,/请先运行 explore/)
})

test('Pi 摘要报告失败位置、未覆盖动作与扫描截断，不向界面倾倒整份 JSON', async () => {
  const {formatSummary}=await import('../auto/report.mjs')
  const msg=formatSummary({action:'matrix',status:'FAIL',generated:3,checks:8,
    counts:{PASS:5,FAIL:1,REVIEW:1,BLOCKED:1},skipped:2,file:'report.html',
    coverage:{discovered:5,attempted:2,remaining:3,limits:{depth:3},truncated:false},
    issues:[{id:'auto-x',device:'phone',status:'FAIL',reason:'failed-toggle',step:2,debug:'private-note'}]})
  for (const s of ['FAIL','生成 3 条','执行 8 项','通过 5','失败 1','阻塞 1','待复核 1','跳过控件 2 次',
    '3 个未尝试','深度限制 3','auto-x','phone','第 2 步','核对选中状态未完成','report.html'])
    assert.ok(msg.includes(s),s)
  assert.doesNotMatch(msg,/private-note|undefined/)
  const scan=formatSummary({status:'PASS',available:106,omitted:6,skipped:2,
    candidates:Array.from({length:100},()=>({key:'0123456789abcdef',role:'button',name:'private-name'}))})
  assert.match(scan,/可操作 106/)
  assert.match(scan,/省略 6/)
  assert.doesNotMatch(scan,/private-|\{|\}/)
  assert.ok(scan.length<600)
  const history=formatSummary({history:[{state:'open',caseId:'auto-x',profile:'keyboard.desktop',reason:'failed-click'}]})
  assert.match(history,/未解决 1/)
  assert.match(history,/auto-x/)
  assert.doesNotMatch(formatSummary({status:'BLOCKED',reason:'private-error'}),/private-/)
  assert.match(formatSummary({status:'BLOCKED',reason:'配置必须是本地小型 JSON'}),/配置必须是本地小型 JSON/)
  assert.doesNotMatch(formatSummary({status:'BLOCKED',reason:'未知的内部异常'}),/本轮本地执行记录|内部异常/)
})

test('同类失败能跳转到时间线，提示真实状态、同轮差异和复验入口，清除未知诊断', async () => {
  const {formatSummary}=await import('../auto/report.mjs')
  const changes={new:1,ongoing:0,reopened:0,fixed:1,untracked:0,inconsistent:1}
  const event={action:'toggle',status:'FAIL',reads:6,durationMs:270,diagnostic:'state-mismatch',
    state:{expected:true,actual:false},name:'PRIVATE_LABEL'}
  const report={action:'retest',status:'FAIL',targetId:'app',changes,history:{open:1,fixed:1},
    failureGroups:[{id:'1234567890abcdef',reason:'failed-toggle',diagnostic:event.diagnostic,count:1,devices:1}],
    rows:[{id:'one',device:'phone',group:'1234567890abcdef',status:'FAIL',step:1,change:'new',inconsistent:true,
      diagnostic:event.diagnostic,reason:'failed-during-discovery',probeStatus:'FAIL',replayStatus:'PASS',
      probeTimeline:[event],timeline:[{...event,status:'PASS',diagnostic:'PRIVATE_PROBE',state:{expected:true,actual:true}}]},
      {id:'two',device:'tablet',status:'PASS',change:'fixed',timeline:[{action:'PRIVATE_ACTION',status:'PASS'}]}]}
  const html=renderReport(report)
  for(const text of ['未解决缺陷复验','失败分组','同轮结果不一致','初探时间线','复跑时间线',
    '状态未达到预期','预期 选中','实际 未选中','观察 6 次','270 ms','本轮修复 1','首次失败 1','/qa retest'])
    assert.ok(html.includes(text),text)
  const anchor=html.match(/href="#(case-\d+)"/)?.[1]
  assert.ok(anchor && html.includes('id="'+anchor+'"'))
  assert.doesNotMatch(html,/PRIVATE_|<script|undefined|NaN/)
  const summary=formatSummary({...report,counts:{PASS:1,FAIL:1,REVIEW:0,BLOCKED:0},issues:report.rows.slice(0,1),checks:2})
  assert.match(summary,/首次失败 1/)
  assert.match(summary,/同轮结果不一致 1/)
  assert.match(summary,/状态未达到预期/)
  assert.match(summary,/本轮修复 1/)
})
