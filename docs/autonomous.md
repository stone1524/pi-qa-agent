# Pi QA v2 · 给一个测试目标，自动生成并复跑用例

## 第一条命令

在克隆的仓库根目录打开 PowerShell。首次运行时安装依赖并记下工具目录。若希望把测试结果保存在其他项目中，先设置 `$QaRoot`，再切换到那个项目目录执行最后一行。

```powershell
npm ci --prefix pi --ignore-scripts
$QaRoot = (Get-Location).Path
& "$QaRoot\pi\start-qa.cmd" .
```

首次体验，在打开的 Pi 里输入 `/qa explore demo`。这会运行一个内置的本地书单页面。给自己的项目测试时，先启动项目原有的隔离开发服务。把下方地址换成页面实际地址。

```text
/qa explore http://127.0.0.1:3000/
```

无需事先创建用例、步骤文件或 `qa.config.json`。也可直接告诉 Pi “自主测试 http://127.0.0.1:3000/ 里的合成表单。先找重要控件，优先检查输入、键盘、错误反馈和新出现的页面状态，生成并执行测试，最后给出失败证据。”

- 直接斜杠命令在本机执行确定的探索策略。只有 `/qa vision` 会主动请求当前 Pi 视觉模型。
- 自然语言模式由 Pi 模型查看 `qa_auto scan` 的候选控件，选择优先顺序、用户模式和预算，工具负责实际操作和独立复跑。普通 Pi 不自动加载此扩展。`/qa tools` 可核对专用入口启用了 `qa_auto`、`qa_ui`、`qa_gate`。
- 请只使用隔离、可重置、获准测试的目标和合成数据。网页会真实执行界面点击，按控件名判断意图有局限。浏览器上下文隔离不会重置服务器数据库。不要把普通用户窗口、生产服务或个人手机当成目标。

## 从发现到复验

| 目的 | 在 Pi 中输入 |
| --- | --- |
| 先观察，不点击 | `/qa scan demo` |
| 自主探索、生成、执行 | `/qa explore demo` |
| 改用键盘、熟练用户或触屏模式 | `/qa explore demo keyboard`，也可用 `expert` 或 `mobile` |
| 用上轮生成的套件复验 | `/qa replay demo`，选择其他模式时追加同一模式名 |
| 多设备或多视口复验 | `/qa matrix demo` |
| 保留初始界面的基线 | `/qa record demo` |
| 检查初始界面变化并生成差异图 | `/qa compare demo` |
| 持续观察十分钟 | `/qa soak demo 600` |
| 查历史失败与已修复用例 | `/qa history demo` |
| 重放历史缺陷 | `/qa regress demo` |
| 让 Pi 的视觉模型审查截图 | `/qa vision demo` |

各命令的 `demo` 都能替换为支持的本机测试网址或已登记的目标名。`/qa demo` 是上一版固定的 8 步 OCR 和图标演示，`/qa explore demo` 才是没有预写用例的自动探索。

### 网页如何自行生成用例

1. 在独立无头浏览器上下文中读取可见的输入框、按钮、复选框、链接等，按角色、名称或 `data-testid` 确定唯一控件。跳过无法确认、重复或高风险的动作。只在指定页面内探索，不枚举站点或端口。
2. 从页面健康检查开始，为可执行控件创建动作与断言。新手检查必填空值、填写和提交，熟练用户使用更短的合成输入，键盘模式测试焦点、Tab 和 Enter/Space，触屏模式使用窄视口和点击手势。
3. 操作后再次观察页面。新控件进入待探索队列。对相同的控件动作去重，记录状态变化。默认每次最多生成 10 条，最多探索 3 层，配置可设 2–30 条和 1–5 层。预算覆盖、跳过和无法独立确认的行为都要在报告中复核。
4. 逐条从干净的新浏览器上下文重放，并检查布局、脚本错误、输入值、复选框状态、展开状态、表单校验和可观察的反馈变化。动态页面若渲染较慢可能需要专项等待条件。自动学习到的页面行为只说明可复现。金额、权限规则和业务数据正确性仍要依据独立需求判断。
5. 若原测试 ID 消失，只在角色、名称和可用性唯一符合时，尝试语义重新定位并记为 `REVIEW`。名称重复、身份冲突时停止。改动建议和原始套件保留在证据目录。先用 `replay` 核对版本差异，确认后再用 `explore` 生成新套件。

网页仅接受本机普通测试 URL，支持 localhost、127.0.0.1 和 IPv6 回环。请使用无查询参数和片段的进入页。自主模式仅放行限定的同源 GET 与 HEAD，阻止跨源请求、写请求、WebSocket 和 Service Worker。依赖这些能力的应用可以提供隔离的前端替身，或使用[原生项目测试和固定界面流程](pi.md)。透明画布和自绘控件缺少语义时，可用已有 OCR 与图像断言，工具不会猜测坐标点击。

## 可选目标设置

要复用设备和预算时，在项目新建 `qa-targets/books.json`，之后用 `/qa explore books`。只需登记目标。下面展示可选字段。

```json
{
  "target": { "kind": "web", "url": "http://127.0.0.1:3000/", "channel": "chrome" },
  "profile": "novice",
  "maxCases": 16,
  "maxDepth": 4,
  "devices": [
    { "name": "desktop", "width": 1366, "height": 768 },
    { "name": "compact", "width": 360, "height": 800, "touch": true }
  ],
  "shareTree": false,
  "allowModelImages": false,
  "visual": { "tolerance": 20, "maxRatio": 0.01, "ignore": [] },
  "soak": { "durationSec": 600, "intervalMs": 1000, "limits": { "maxFailures": 0, "timeoutMs": 30000 } }
}
```

默认矩阵使用桌面、390 × 844 手机与 768 × 1024 平板视口。同一套用例按设备分别执行，桌面补测键盘和简短输入。触屏和视口属于浏览器模拟。真实 Android 和 Windows 适配器仅接入显式登记的专用测试设备。使用各设备的独立序列号或窗口 PID，矩阵串行执行，避免多个操作争抢焦点。每组最多 8 个设备。请先把同组目标置于同一初始状态。

**Windows** 的目标示例使用同一登录会话中的专用测试程序，替换 PID 和窗口标题。

```json
{
  "target": { "kind": "windows", "pid": 12345, "title": "QA Sandbox", "dedicated": true },
  "interact": false
}
```

**Android** 的目标示例使用两个已启动同一测试包的模拟器。

```json
{
  "target": { "kind": "android", "serial": "emulator-5554", "packageName": "org.example.qa", "dedicated": true },
  "devices": [
    { "name": "small", "serial": "emulator-5554" },
    { "name": "large", "serial": "emulator-5556" }
  ],
  "interact": false
}
```

原生目标默认仅读控件树并复验唯一控件。只有显式启用 `interact` 才会在专用测试应用上尝试“帮助、详情、展开”等有限的展示导航。点击不重置系统或应用。原生控件改名只提出替换建议。应用需自行准备一致的可重复初始状态。Windows 自绘和 Android 不同厂商的焦点输出可能导致阻塞。

## 持续运行、历史复用和视觉评审

- **持续运行**。`soak` 在同一网页上周期性检查控件、水平溢出和浏览器错误。记录每轮延迟、异常、中断和超时，另采集执行器 CPU、常驻内存及浏览器目标的 JS 堆。`maxP95Ms`、`maxRssGrowthBytes`、`maxHeapGrowthBytes`、`maxFailures`、`maxIterations` 可设限。默认 60 秒，最多 31 天。停止时间只约束开始新一轮，最后一轮有独立超时。持续观察不能代表服务器压力测试。执行器 CPU、RSS 不能代表业务进程。
- **历史库与跨项目复用**。失败的可重放步骤按目标、用户模式、设备和步骤去重。复验通过标记 fixed，再次失败会重开。环境阻塞不伪装成业务缺陷。再次探索时自动追加旧缺陷。难以脱敏的步骤不会进入历史库。不同目标之间仅迁移检查类别。项目有适用的历史失败后，`.qa-auto/qa-patterns.json` 只保存类别名，复制到另一个项目根目录即可复用。例如布局问题会追加 320 像素窄屏检查。无需复制原项目定位器、输入或截图。
- **视觉回归**。`record` 仅首次创建基线，已有基线时阻塞。`compare` 保存本轮画面与像素差异图，尺寸变化直接失败。色差容限默认为 20，变化比例上限为 1%。`ignore` 只排除指定矩形的差异计算，不能遮盖原图。原生目标需要 `allowVisual: true`。网页在截取初态时遮盖输入框、可编辑区和 `data-qa-private` 标记。请事先核对其他文本和图片内容。
- **多模态评审**。仅在用户明确输入 `/qa vision 目标` 时，将一张处理过的初始界面图交给 Pi 当前选择的视觉模型。非演示目标需登记 `allowModelImages: true`。最长边 1024 像素，可能涉及外部模型服务及费用。模型按可见证据检查排版、遮挡、文字对比、反馈与操作成本，并标记无法从单张图确认的事项。模型不支持图片时会提示。评审意见不改变自动判定，也不代替真人试用。

## 证据与持续集成

输出在启动目录 `.qa-auto/`。每轮独立目录内的 `report.html` 为可读报告，`report.json` 为结构化证据，`suite.json` 为本轮生成或执行的套件。长期测试另有 `soak.ndjson` 和 `soak.json`。目标哈希子目录保留最近一轮套件、已录制的基线和去重后的历史。自动套件可能包含控件名和合成输入，按项目数据管理。默认不保存截图。默认给模型的网页候选只有控件编号和角色，若在合成数据上明确配置 `shareTree: true`，才返回候选名称。

持续集成可直接使用同一套执行器，不依赖在线模型。在 PowerShell 中将 `$QaRoot` 设为工具仓库的绝对路径，切换到被测项目目录执行下面的命令。

```powershell
node "$QaRoot\pi\auto.mjs" explore http://127.0.0.1:3000/
node "$QaRoot\pi\auto.mjs" replay http://127.0.0.1:3000/
```

退出码 0 对应检查通过或成功完成记录、查询等操作，1 为检查失败，2 为配置或环境阻塞，3 为待复核。查询历史、只读扫描和录制基线不代表业务验收通过。可将执行命令加入[多维度质量检查](usage.md)。已配置 `QA_METRICS_FILE` 时，成功的测试会提供 checks、passed、failures，以及适用的 states、p95_ms、iterations 或 changed_ratio。

迁移源码包时保留完整目录结构，在 `pi` 子目录运行 `npm ci --ignore-scripts` 和 `npm test`。开发验证环境为 Windows x64、Node.js 24.16.0、Pi 1.5.0、Chrome。`node checks/offline-rpc.mjs` 使用纯本地的模拟提供方验证 Pi 工具与图像传递，不代表真实模型的判断质量。
