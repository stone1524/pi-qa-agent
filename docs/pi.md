# Pi 命名用例与项目套件

**首次使用先看 [零用例自主探索](autonomous.md)**。只给出本机网址即可自动探索。本文用于已有明确业务要求和固定步骤的项目。

Pi 可以自主生成并复跑用例，也能选择固定用例、解释证据和建议下一轮复验。固定流程按项目登记的步骤操作，观察或断言失败就停止该流程。命令行也能独立运行。专用 Pi 入口没有启用通用文件编辑或终端工具。

## 一分钟试用

在工具仓库根目录打开 PowerShell，执行下面的命令。之后可把目标项目文件夹拖到启动脚本上。仅本次 Pi 进程加载测试扩展，常规 Pi 配置保持原样。

```powershell
npm ci --prefix pi --ignore-scripts
.\pi\start-qa.cmd .
```

进入 Pi 后，先输入 `/qa demo`。它只用内置表单，不需要业务项目或测试设备。可再用 `/qa tools` 核对启用的工具为 `qa_auto`、`qa_ui` 和 `qa_gate`。直接输入斜杠命令走本地扩展，不需要发起模型推理。用自然语言对话会使用你在 Pi 中配置的模型。

| 在 Pi 中输入 | 用途 |
| --- | --- |
| `/qa demo` | 在无头 Chrome 内执行 8 步，包括画布英文 OCR 和完成图标匹配 |
| `/qa list` | 列出当前项目 `qa-ui` 目录里以 JSON 文件名登记的用例 |
| `/qa observe save` | 打开名为 save 的测试目标并观察初态，不执行用例中的点击或填写 |
| `/qa run save` | 执行该用例，输出每步结果和本地 HTML 路径 |
| `/qa plan ci` | 读取项目 `qa.config.json` 检查范围，不执行测试命令 |
| `/qa suite ci` | 运行已接入的项目套件。可换 `smoke` 或 `release` |

可向专用 Agent 说“列出用例，观察 save 的合成界面，建议三条边界用例，先不要点击”，或“运行 save，指出第一个失败步骤、未执行步骤与复现依据”。先准备已审查的项目配置。只在获授权的隔离测试项目里使用，套件模式会以当前用户权限运行配置指定的项目程序。

### 试用一个可修改的网页用例

在一个终端启动合成页面，在另一个终端启动指向示例项目的 Pi。之后依次输入 `/qa list`、`/qa observe save` 和 `/qa run save`。完成后在服务终端按 Ctrl+C 停止。

```powershell
# 终端一，在工具仓库根目录运行
node .\pi\example\server.mjs
# 终端二，也在工具仓库根目录运行
.\pi\start-qa.cmd .\pi\example
```

## 给自己的项目登记界面

在目标项目创建 `qa-ui/save.json`。ID 由文件名决定，允许英文字母、数字、下划线和连字符。下例适配本地表单，实际项目需调整 URL、控件名、测试数据和预期结果。没有已启动的目标服务时，运行将被阻塞。

```json
{
  "target": { "kind": "web", "url": "http://127.0.0.1:41782/", "width": 720, "height": 600 },
  "steps": [
    { "action": "tree" },
    { "action": "fill", "role": "textbox", "name": "Task", "value": "Report" },
    { "action": "click", "role": "button", "name": "Save" },
    { "action": "expect", "id": "state", "text": "Report saved" },
    { "action": "ocr", "text": "TEST PASSED", "language": "en-US" },
    { "action": "layout" },
    { "action": "errors" }
  ]
}
```

**尚无定位器时**，可以先只写 `target`，对合成环境按需设 `"shareTree": true`，然后执行 `/qa observe save`。根据真实控件树补步骤。运行模式要求 1–40 步，至少有一项明确断言。让 Codex 接入时可说“`$ai-qa 给当前项目新增一条 Pi 界面用例，读取本地测试页面，覆盖核心操作和失败反馈。使用合成数据，把它接入 ci 并实际复验。`”

| 测试范围 | 操作与断言 |
| --- | --- |
| 控件树 | `tree` 核对有可读节点。`expect` 核对一个匹配项。`click` 只操作唯一匹配的控件。定位方式在 `id`、`role + name` 中选一种。 |
| 网页操作 | `fill` 用 `value` 填写合成数据。`press` 的 `key` 可为 Enter、Tab、Space、Escape、ArrowUp、ArrowDown。`expect` 可加 `text` 核对去除首尾空白后的完整可见文字。 |
| 网页体验 | `layout` 检查页面水平溢出，默认容差 0 像素，可设 `tolerance`。`errors` 核对截至当前步骤的 JS 异常、控制台错误和 HTTP 错误计数。窄屏、键盘路径和默认视口分别登记。 |
| 本地 OCR | `ocr` 按行精确匹配 `text`，要求恰好一行。中文可用 `"language":"zh-Hans"`，英文用 `en-US`。适合画布、自绘文字和界面状态反馈。 |
| 模板识别 | `{"action":"image","template":"done.png","threshold":0.96}` 在当前画面中查找同目录的 PNG。可用 `"region":{"x":0,"y":0,"width":300,"height":200}` 缩小范围，原点为截图左上角。 |
| 证据 | `capture` 需显式开启 `keepEvidence`。每次测试将步骤结果写到项目的 `.qa-reports/ui-*/report.html` 和 `ui-result.json`。报告保留首次失败步骤，未执行项不会算作通过。 |

模板按同尺度像素相似度判定，默认阈值 0.96。透明模板背景被忽略，截图上限 1000 万像素，模板上限 65536 像素。大图先筛候选再复核，有漏检可能。不同 DPI、主题和缩放级别分别准备模板。OCR 和图像匹配仅用于验证，缺失或重名控件不会触发坐标猜测点击。优先使用控件语义执行操作，再用独立证据核对业务结果。自动体验检查不能代替实际用户试用。

### 三种适配器

- **网页** 使用 Playwright 和新建的独立浏览器上下文。`id` 使用 `data-testid`。仅支持本机测试 URL，默认 Chrome，可选 `channel` 为 `msedge` 或已安装的 `chromium`。针对同源 HTTP 页面设计，限制跨源资源和 WebSocket。涉及多源登录或实时连接的项目应使用隔离替身或原生项目测试。
- **Windows** 使用 UI Automation。`target` 示例为 `{"kind":"windows","pid":12345,"title":"QA Sandbox"}`。用当前登录会话中独立测试程序的实际 PID 与区分大小写的主窗标题。`id` 为 AutomationId，按钮可写 `{"action":"click","role":"Button","name":"Save"}`。用 InvokePattern 调用按钮，后续 `expect` 读取状态。控件树上限 256 个节点、32 层。截图仅使用指定窗口的 PrintWindow。自绘、复杂多进程或 GPU 窗口可能无语义、返回空白或被阻塞。
- **Android** 用指定序列号的 ADB 测试环境。`target` 示例为 `{"kind":"android","serial":"emulator-5554","packageName":"org.example.qa","dedicated":true}`。只登记模拟器或专用测试机，不使用日常手机。先手动将测试应用置于前台，关闭输入法与弹窗。`id` 使用完整 resource-id，例如 `org.example.qa:id/save`。`role` 用原生类名，`name` 优先 content-desc，其次 text。只点击唯一、可用、可点击的控件中心。执行期间不要切换窗口。截图按应用根边界遮盖外围像素。依赖设备支持标准焦点输出和 UIAutomator XML，检查焦点与点击无法合为原子操作。本次仅通过合成数据模拟测试。

### 数据边界

默认不在报告里保存控件原文、输入值或原始画面。三项开关都在用例顶层，彼此独立。仅对无敏感信息的合成数据启用。

| 设置 | 影响 |
| --- | --- |
| `"keepEvidence":true` | 本地保留相应步骤的控件树、OCR 文字和测试截图。自行管理访问范围和保留期。 |
| `"shareTree":true` | `observe` 返回截断后的初始控件树，可能含界面文本。默认只返回数量。 |
| `"shareOcr":"zh-Hans"` | `observe` 额外执行本地 OCR 并返回截断后的文字行。默认关闭。 |

用模型工具观察时，共享的内容可能进入配置的模型服务。截图文件本身不会作为工具输出发给模型。页面、日志和报告都应按数据处理。运行前复核项目配置和脚本。不要把测试入口当作隔离沙箱。

## 接入已有自动化流程

将下列对象加入 [项目配置](usage.md) 的 `checks`。把示例路径替换为实际工具路径，或者将整套工具的源码随项目维护。项目工作目录保持为目标项目根目录。

```json
{
  "id": "UI01",
  "title": "用户可保存一条任务",
  "area": "usability",
  "level": "ci",
  "command": ["node", "../pi-qa-agent/pi/ui.mjs", "run", "save"],
  "timeoutSec": 90,
  "metrics": [{ "name": "assertions", "min": 4 }]
}
```

独立 UI 命令的返回码为 0 通过、1 断言失败、2 阻塞。作为外层项目命令时，非零退出都会记作该命令失败，详细原因请查看对应的 UI 结果。成功时还提供 `steps`、`elapsed_ms` 和 `assertions` 三个指标。总耗时包含启动浏览器、截图和 OCR，业务性能应使用独立基准。

迁移时复制完整工具目录（包含同级 `lib`），在 `pi` 目录执行 `npm ci --ignore-scripts`。需要可用的 Pi CLI 和 Node.js，本次验证环境为 Pi 1.5.0、Node 24.16.0、Windows x64 和 Chrome。OCR 与桌面适配器需要 Windows PowerShell 5.1 和相应系统组件，Android 适配器需要本机 ADB。直接调用 `node ui.mjs demo` 可单独检查界面执行器。用 `npm test` 运行适配器回归。
