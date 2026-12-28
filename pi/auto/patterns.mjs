import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readJSON, writeJSON } from './targets.mjs'
import { compactSample } from './steps.mjs'
import { withWriteLock } from './storage.mjs'

// 跨项目复用只传检查类别，隔离各项目控件名、测试输入和操作序列。
const names=['narrow-layout','keyboard-focus','field-value','browser-errors','repeated-toggle']
export function patterns(base,root) {
  const result=new Set()
  for (const file of [join(root,'qa-patterns.json'),join(base,'qa-patterns.json')]) {
    if(!existsSync(file))continue
    const data=readJSON(file)
    if(data?.version!==1 || !Array.isArray(data.checks) || data.checks.some(x=>!names.includes(x)))
      throw Error('回归模式文件格式不正确')
    for (const x of data.checks) result.add(x)
  }
  return [...result]
}
export function updatePatterns(base,root,defects) {
  return withWriteLock(base,()=>mergePatterns(base,root,defects))
}
function mergePatterns(base,root,defects) {
  const file=join(base,'qa-patterns.json')
  const checks=new Set(patterns(base,root))
  for(const item of defects) {
    if(item.reason==='failed-layout')checks.add('narrow-layout')
    if(item.reason==='failed-errors')checks.add('browser-errors')
    for(const s of item.steps) {
      if(['focused','press'].includes(s.action))checks.add('keyboard-focus')
      if(['fill','checkValue'].includes(s.action))checks.add('field-value')
      if(s.action==='toggle')checks.add('repeated-toggle')
    }
  }
  if(checks.size)writeJSON(file,{version:1,checks:[...checks].sort()})
}
export function transfer(checks,cases) {
  const tasks=[]
  for(const check of checks) {
    const generic={kind:'history',id:'prior-'+check,hints:{}}
    if(check==='narrow-layout')tasks.push({...generic,narrow:true,steps:[{action:'layout'}]})
    if(check==='browser-errors')tasks.push({...generic,steps:[{action:'errors'}]})
    if(check==='keyboard-focus'||check==='field-value') {
      const c=cases.find(c=>c.kind==='input'&&c.steps[0].action==='fill')
      if(!c)continue
      const {value, ...loc}=c.steps[0]
      const steps=check==='keyboard-focus'?[{...loc,action:'focused'}]:
        [{...loc,value:compactSample(value)},{...loc,action:'checkValue',value:compactSample(value)}]
      tasks.push({...generic,steps,hints:c.hints})
    }
    if(check==='repeated-toggle') {
      const c=cases.find(c=>c.steps[0].action==='click' && c.steps[1]?.action==='toggle' &&
        ['checkbox','switch'].includes(c.hints?.[0]?.role))
      if(!c)continue
      const [click,toggle]=c.steps
      tasks.push({...generic,steps:[click,toggle,click,{...toggle,checked:!toggle.checked}],
        hints:{0:c.hints[0],1:c.hints[1],2:c.hints[0],3:c.hints[1]}})
    }
  }
  return tasks
}
