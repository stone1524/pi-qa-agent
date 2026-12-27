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
