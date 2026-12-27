// 仅返回汇总数字。标题、负责人和备注都留在输入端。
export function summarize(text) {
  let tasks;
  try {
    tasks = JSON.parse(text);
  } catch {
    // 解析器的原生错误可能带有原文片段。
    throw new TypeError('请输入有效的 JSON 数组');
  }
  if (!Array.isArray(tasks)) throw new TypeError('请用数组包裹任务列表');

  let done = 0;
  for (const [index, task] of tasks.entries()) {
    if (typeof task?.done !== 'boolean') {
      throw new TypeError(`第 ${index + 1} 条任务的 done 必须为 true 或 false`);
    }
    if (task.done) done++;
  }
  return { total: tasks.length, done, remaining: tasks.length - done };
}
