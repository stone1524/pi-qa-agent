import { hash } from './steps.mjs'

// 按需加载本地规则。定位摘要只在本轮内去重，不写入文件或传给模型。
const matches=Symbol('rule-targets')
const tags=['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']
const impacts=['critical','serious','moderate','minor']
function rules(list) {
  return list.map(item=>({
    id:/^[a-z][a-z0-9-]{0,63}$/.test(item.id)?item.id:'unknown',
    impact:impacts.includes(item.impact)?item.impact:'unknown',
    nodes:item.nodes.length
  }))
}

export async function auditPage(page,signal) {
  let timer
  try {
    signal?.throwIfAborted()
    const {AxeBuilder}=await import('@axe-core/playwright')
    await page.waitForLoadState('load',{timeout:5000})
    const builder=new AxeBuilder({page}).exclude('[data-qa-private]')
      .options({resultTypes:['violations','incomplete']}).withTags(tags)
    const result=await Promise.race([
      builder.analyze(),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),15000)})
    ])
    const accessibility={
      passedRules:result.passes.length,
      violations:rules(result.violations),
      incomplete:rules(result.incomplete),
      [matches]:result.violations.flatMap(rule=>rule.nodes.map(node=>hash([rule.id,node.target])))
    }
    if (accessibility.violations.length) return {status:'FAIL',reason:'failed-accessibility',accessibility}
    if (accessibility.incomplete.length || !accessibility.passedRules)
      return {status:'REVIEW',reason:'accessibility-review',accessibility}
    return {status:'PASS',accessibility}
  } catch {
    signal?.throwIfAborted()
    return {status:'BLOCKED',reason:'accessibility-unavailable'}
  } finally {clearTimeout(timer)}
}

export function auditSummary(rows,planned) {
  if (!planned) return
  const scans=rows.flatMap(row=>row.accessibility?[row.accessibility]:[])
  const rules=new Set()
  const unique=new Set()
  let violations=0, incomplete=0
  for(const scan of scans) {
    for (const key of scan[matches]) unique.add(key)
    for (const rule of scan.violations) {
      violations+=rule.nodes
      rules.add(rule.id)
    }
    for (const rule of scan.incomplete) incomplete+=rule.nodes
  }
  return {planned,scans:scans.length,violations,uniqueViolations:unique.size,incomplete,rules:[...rules].sort()}
}
