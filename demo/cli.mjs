import { readFileSync } from 'node:fs';
import { summarize } from './summary.mjs';

const help = `用法：node cli.mjs [--help]
从标准输入读取任务数组，只输出总数、已完成数和剩余数。
输入示例：[{"done":true},{"done":false}]`;
const args = process.argv.slice(2);

if (args.length === 1 && args[0] === '--help') {
  console.log(help);
} else if (args.length || process.stdin.isTTY) {
  console.error(help);
  process.exitCode = 2;
} else {
  try {
    console.log(JSON.stringify(summarize(readFileSync(0, 'utf8'))));
  } catch (error) {
    const reason = error instanceof TypeError ? error.message : '读取失败，请检查标准输入';
    console.error(`${reason}。运行 node cli.mjs --help 查看示例。`);
    process.exitCode = 1;
  }
}
