import { createHash } from 'node:crypto'

export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,16)
export const identity = n => hash([n.role,n.name])
// 只供本轮判重使用。Symbol 字段不会进入时间线 JSON 或报告。
export const observedChoice=Symbol('observedChoice')

// 规划、重放、历史保存必须认可同一组可核对的步骤。
export const stateFields = new Map([
  ['toggle','checked'], ['expanded','expanded'], ['selected','selected'], ['pressed','pressed']
])
export const controlAssertions = new Set([
  'nativeValid','checkValue','checkChoice','expect','focused',...stateFields.keys()
])
export const assertions = new Set(['layout','errors','feedback','accessibility',...controlAssertions])

// 只有这些合成输入可以用于自动操作和历史复验。
export const samples = ['QA Sample','QA 42','QA12','QA1','QA','Q']
export function sampleFor(n,profile) {
  const cap=n.maxLength>0?n.maxLength:Infinity
  const preferred=profile==='expert'?Math.min(cap,5):cap
  return samples.find(v=>v.length<=preferred)
}
export const compactSample = value => value==='QA Sample'?'QA 42':value

export function activationKey(role) {
  if (['checkbox','switch','radio'].includes(role)) return 'Space'
  if (['button','link','tab','menuitem'].includes(role)) return 'Enter'
}
