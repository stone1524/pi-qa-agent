# 把 AI 自动化测试接入项目

需要 Pi 自动发现界面并执行测试时，请看 [零用例自主探索](autonomous.md)。需要固定控件树、OCR 或图像断言时可用 [Pi 命名用例](pi.md)。

## 直接对 Codex 说

在目标项目里选一句即可。AI 负责理解需求、补测试和复核证据，执行器负责运行固定命令、核对指标和生成报告。命令行执行器无需模型密钥。

**需求和改动 → 风险与验收条件 → AI 分工补测 → 按档执行 → 对照证据判定 → 修复复验或人工确认 → 沉淀回归用例**

| 目的 | 可直接复制的请求 |
| --- | --- |
| 第一次接入 | `$ai-qa 先读当前项目的需求和已有测试，为核心用户流程接入自动化测试。允许多 Agent 分工，执行 ci 并给我报告。保留无法确认的验收项，不改业务代码。` |
| 开发中 | `$ai-qa 根据本次改动补回归用例，跑 smoke，说明最可能受影响但没测到的地方。` |
| 合并前 | `$ai-qa 执行 ci，核对测试实际收集数量、数据保护、操作反馈和性能预算。保留首次失败证据。` |
| 发布前 | `$ai-qa 做 release 验收，复核支持平台、真实用户任务、性能基线和恢复能力，列出须人工确认的事项。` |
| 只要设计 | `$ai-qa 只读分析，给我按风险排序的测试矩阵和预算建议，不执行命令、不修改文件。` |

先确定主流程、数据边界和支持平台。用例设计、分工与回归方法见 [实操手册](playbook.md)。完整配置见 [离线示例](../demo/qa.config.json)。示例是任务统计工具，不能证明业务项目已通过测试。

在工具目录运行 `node qa.mjs run ci demo` 可生成示例报告。演示脚本 `demo/performance.mjs` 引用工具目录的指标模块。若把它移到已接入项目的 `tests/` 中，需要把导入路径设为 `../.qa/lib/metrics.mjs`，并替换工作负载和阈值。

## 手动接入与持续集成

执行器使用 Node.js 22+ 内置模块。被测项目可使用自己的语言与测试框架，依赖按项目约定准备。下例在 Windows 的**被测项目根目录**执行，假定工具仓库和项目位于同一个父目录，工具目录名为 `pi-qa-agent`。如位置不同，请将首条命令中的路径替换为实际路径。

```powershell
node ../pi-qa-agent/qa.mjs init .
node .qa/qa.mjs plan ci
```

`init` 仅在现有目录中新增 `.qa/` 和 `qa.config.json`，遇到同名目标会停止。第一份配置保留待接入项。按实际项目修改用例并替换 `todo`。`plan` 只检查配置结构和计划，返回成功也不代表执行过测试。接好后运行对应档位。

```text
node .qa/qa.mjs run smoke
node .qa/qa.mjs run ci
node .qa/qa.mjs run release
```

希望保留代码库原结构时，可只放 `qa.config.json`，直接调用技能目录的 `qa.mjs run ci 项目目录`。含空格的路径要加引号。

| 档位 | 触发建议 | 最少包含的维度 |
| --- | --- | --- |
| `smoke` | 本地改动后 | 核心功能 |
| `ci` | 合并请求或主干提交 | 前档全部，加安全与隐私、易用性、性能 |
| `release` | 候选版本 | 前两档全部，加可靠性、兼容性。按需加人工验收 |

每个维度可有多条检查，越早纳入，后续执行的档位越多。高风险项目可将必测项前移或追加，跨平台构建要在各目标环境独立执行。检查按配置顺序串行运行。避免同一环境同时跑多个性能任务。

**接入现有 CI** 时将 `.qa/`、配置和项目测试纳入版本控制。准备好 Node 和业务依赖，在已审查的隔离工作区加入命令 `node .qa/qa.mjs run ci`，保留退出码。把输出目录中的报告作为受限工件，配置失败时也保留已有报告。发布阶段使用 `release`，将退出码 3 路由到人工审批，其他非零码阻止通过。仓库内的执行器是接入时的副本，全局技能更新后由项目复核差异再升级。这里没有自动改动远端流水线或设置定时任务。

## 如何填配置

顶层包含 `version`（当前为 1）、`project` 和 `checks` 数组。每项用唯一的英文、数字或短横线等标识 `id`、简短 `title`、维度 `area` 和最低档位 `level`。以下是数组中的一个示例对象。

```json
{
  "id": "P01",
  "area": "performance",
  "level": "ci",
  "title": "本地查询，固定数据集",
  "command": ["node", "tests/bench.mjs"],
  "timeoutSec": 60,
  "metrics": [
    { "name": "p95_ms", "min": 0, "max": 80, "unit": "ms" },
    { "name": "samples", "min": 200, "unit": "次" },
    { "name": "errors", "min": 0, "max": 0 }
  ]
}
```

- `area` 的六个基础值为 `functional`、`security`、`usability`、`performance`、`reliability`、`compatibility`。扩展值为 `integration`、`accessibility`、`data`、`maintainability`、`observability`、`ai`。
- 每项在 `command`、`todo`、`review` 中选一个。`todo` 字符串说明缺什么，选中就阻塞。`review` 字符串描述人工验收任务，选中则待验收。仅 `command` 可指定 `timeoutSec` 和 `metrics`。
- `command` 是可执行文件和各参数组成的数组，工作目录为项目根目录，无交互式输入，不展开管道或通配符。可用 `["node","--test","tests/core.test.mjs"]`，也可用 `["python","-m","pytest","tests/test_core.py"]`（需相应解释器与依赖）。Windows 建议直接调用可执行程序。需要多步处理时写项目脚本。超时默认 120 秒，可选 1 至 3600 的整数。
- 子进程继承当前环境和用户权限。只运行已审查的命令与依赖，使用隔离测试资源、最小必要权限和合成数据。不要把凭据写到命令、配置、截图或报告中。直接调用脚本并不提供沙箱。
- 无指标的命令以退出码判定。测试框架必须对失败返回非零。若它可能在没有收集到用例或必测用例被跳过时返回成功，应在适配层核对执行数。示例中的 [Node 用例计数脚本](../demo/node-counts.mjs) 读取 TAP 汇总，对 `passed` 设下限，对 `skipped`（含待实现用例）设上限。用例数不能证明断言有效。其他框架需要适配自己的结果格式。

### 性能及其他数值指标

自动执行的 `performance` 项必须设置指标。其他自动项也可指定。命令成功退出后，执行器从该次专用的 `QA_METRICS_FILE` 绝对路径读取至多 64 KiB 的 UTF-8 JSON 对象。示例脚本末尾可这样写，变量来自真实采样。

```js
import { writeFileSync } from 'node:fs'
import { percentile } from '../.qa/lib/metrics.mjs'

const measured = {
  p95_ms: percentile(successfulDurationsMs, 95),
  samples: successfulDurationsMs.length,
  errors: failedRequests
}
writeFileSync(process.env.QA_METRICS_FILE, JSON.stringify(measured))
```

`percentile` 采用最近秩法。指标名使用英文字母开头的简短标识。每项至少有 `min` 或 `max`，包含边界。执行器仅保留配置内声明的有限数值，缺失或类型错误会阻塞，越界会失败，单位由测试脚本统一。示例中的毫秒数仅用于说明。实际预算先按需求和同环境多轮数据确定，稳定后再作为合并条件。若需比较基线，适配脚本可额外输出回退百分比并配上限，同时保留基线出处和可比条件。

## 读报告与处理失败

每次有效的 `run` 在项目 `.qa-reports/时间-档位-随机值/` 中写入 `report.html` 和 `report.json`，有人工项则附 `review.md`。配置无法解析或缺少所选档位的必需领域时，执行前停止，终端给出原因。目录内默认新建只忽略报告的 `.gitignore`，已有同名文件保持原样。

| 状态 | 退出码 | 处理 |
| --- | --- | --- |
| `PASS` | 0 | 所选档位的配置项通过，仍需核实测试内容 |
| `FAIL` | 1 | 命令非零退出或指标越界，保留首次结果并独立复现 |
| `BLOCKED` | 2 | 缺配置、未接入、命令无法启动、超时或指标无效，先排除阻塞 |
| `REVIEW` | 3 | 还有人工验收，按本轮验收表记录证据并在发布流程确认 |
| `NOT_RUN` | 不参与 | 比本轮更高档的项目，不计入通过数 |

混合状态按 `BLOCKED → FAIL → REVIEW → PASS` 排序。报告按检查项计数，单项可包含多条底层测试。人工记录独立保存，填写验收表不会改变原始结果或给后续版本自动放行。Git HEAD 仅标记提交，未提交改动和运行环境差异需另外记录。

默认不保存子进程原始输出。先用 ID 回到配置核对命令，必要时在本地单独复现。确认日志可展示后可在 `run` 末尾加 `--verbose` 查看终端输出。外层终端或 CI 可能另行存档。将首次失败、复验及残余风险分别留证。
