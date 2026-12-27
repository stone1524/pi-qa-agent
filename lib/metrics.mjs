const fields = new Set(['name', 'min', 'max', 'unit'])
const identifier = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

function isRecord(value) {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function validateMetrics(rules) {
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new TypeError('指标规则必须是非空数组')
  }
  const names = new Set()
  for (const [i, rule] of rules.entries()) {
    const label = `第 ${i + 1} 条指标规则`
    if (!isRecord(rule) || Object.keys(rule).some(key => !fields.has(key))) {
      throw new TypeError(label + '结构或字段不合法')
    }
    const { name, unit, min, max } = rule
    if (!Object.hasOwn(rule, 'name') || typeof name !== 'string' ||
        !identifier.test(name) || name === 'prototype' || Object.hasOwn(Object.prototype, name)) {
      throw new TypeError(label + '名称不合法')
    }
    if (names.has(name)) throw new TypeError(label + '名称重复')
    names.add(name)
    if (Object.hasOwn(rule, 'unit') &&
        (typeof unit !== 'string' || !unit.trim() || unit.length > 24 || /\p{Cc}/u.test(unit))) {
      throw new TypeError(label + '单位不合法')
    }
    const hasMin = Object.hasOwn(rule, 'min')
    const hasMax = Object.hasOwn(rule, 'max')
    if ((!hasMin && !hasMax) || (hasMin && !Number.isFinite(min)) || (hasMax && !Number.isFinite(max))) {
      throw new TypeError(label + '需提供有限数值的上限或下限')
    }
    if (hasMin && hasMax && min > max) throw new RangeError(label + '下限高于上限')
  }
}

export function evaluateMetrics(rules, values) {
  validateMetrics(rules)
  if (!isRecord(values)) throw new TypeError('指标结果必须是 JSON 对象')
  return rules.map((rule, i) => {
    const value = values[rule.name]
    if (!Object.hasOwn(values, rule.name) || !Number.isFinite(value)) {
      throw new TypeError(`第 ${i + 1} 个指标缺失或不是有限数值`)
    }
    const pass = (!Object.hasOwn(rule, 'min') || value >= rule.min) &&
      (!Object.hasOwn(rule, 'max') || value <= rule.max)
    return { ...rule, value, pass }
  })
}

// 最近秩法，P95 取从小到大排列后的第 ceil(N × 95 / 100) 个值。
export function percentile(samples, percent) {
  if (!Array.isArray(samples) || !samples.length) throw new TypeError('样本必须是非空数组')
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
    throw new RangeError('百分位必须大于 0 且不超过 100')
  }
  const sorted = [...samples]
  if (!sorted.every(Number.isFinite)) throw new TypeError('样本必须全为有限数值')
  sorted.sort((a, b) => a - b)
  const rank = Math.max(1, Math.ceil(sorted.length * percent / 100))
  return sorted[rank - 1]
}
