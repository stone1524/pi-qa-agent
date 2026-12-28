import { XMLBuilder } from 'fast-xml-parser'
import { issueText } from './report.mjs'

const elements={FAIL:'failure',BLOCKED:'error',REVIEW:'skipped'}
const seconds=ms=>((Number.isFinite(ms) && ms>=0?ms:0)/1000).toFixed(3)
const identifier=s=>typeof s==='string' && /^[a-z0-9._-]{1,100}$/i.test(s)?s:'unknown'

// 一行对应一次设备与输入方式的执行。若只有整轮判定没有对应行，显式导出运行状态。
export function renderJUnit(report) {
  const rows=[...report.rows]
  if (report.status!=='PASS' && !rows.some(r=>r.status===report.status))
    rows.push({run:true,status:report.status,reason:report.reason})
  const used=new Map()
  const tests=rows.map(row=>{
    const scope=[report.targetId,row.device,row.profile].map(identifier).join('.')
    const base=row.run?'run.'+identifier(report.targetId):scope+'.'+identifier(row.id)
    const n=(used.get(base)??0)+1
    used.set(base,n)
    const result={
      '@_name':n===1?base:base+' #'+n,
      '@_classname':row.run?'pi-qa.run':'pi-qa.'+scope,
      '@_time':seconds(row.durationMs)
    }
    const element=elements[row.status]
    if (element) result[element]={'@_type':row.status,'@_message':issueText(row)||row.status}
    return result
  })
  const count=key=>tests.filter(t=>t[key]).length
  const stats={'@_tests':tests.length,'@_failures':count('failure'),'@_errors':count('error'),
    '@_skipped':count('skipped'),'@_time':seconds(report.elapsedMs)}
  const testsuite={...stats,'@_name':'Pi QA '+identifier(report.action)}
  // CI 保留每一次失败。另给出本轮实际写入历史的缺陷数，避免把重复执行当作新增缺陷。
  if (Number.isSafeInteger(report.recordedFailures)) {
    const metrics={recordedFailures:report.recordedFailures,duplicate:report.changes.duplicate,untracked:report.changes.untracked}
    testsuite.properties={property:Object.entries(metrics).map(([name,value])=>({'@_name':'pi.qa.'+name,'@_value':value}))}
  }
  testsuite.testcase=tests
  const xml=new XMLBuilder({ignoreAttributes:false,format:true,suppressEmptyNode:true})
  return '<?xml version="1.0" encoding="UTF-8"?>\n'+xml.build({testsuites:{...stats,testsuite}})
}
