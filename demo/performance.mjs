import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';
import { percentile } from '../lib/metrics.mjs';
import { summarize } from './summary.mjs';

// 每次解析并汇总同一份 1000 条任务的输入。计时不含文件、进程启动和断言。
const input = JSON.stringify(Array.from({ length: 1000 }, (_, i) => ({
  title: `任务 ${i}`, done: i % 4 === 0
})));
const timings = [];
for (let i = 0; i < 20 + 120; i++) {
  const start = performance.now();
  const result = summarize(input);
  const elapsed = performance.now() - start;
  assert.deepEqual(result, { total: 1000, done: 250, remaining: 750 });
  if (i >= 20) timings.push(elapsed);
}

const p95 = Math.ceil(percentile(timings, 95) * 1000) / 1000;
const json = JSON.stringify({ p95_ms: p95, samples: timings.length });
const output = process.env.QA_METRICS_FILE;
if (output) {
  assert.ok(isAbsolute(output), 'QA_METRICS_FILE 需要绝对路径');
  writeFileSync(output, json);
} else {
  console.log(json);
}
