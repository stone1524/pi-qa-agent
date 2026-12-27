# Pi QA Agent

给出一个本机测试网址，让 Pi 发现界面控件、生成操作路径、在新的浏览器上下文里逐条复跑，并生成 HTML 报告。首次探索无需编写用例或准备项目配置。

例如，一个表单的“帮助”按钮藏在“更多”菜单里。探索器会先展开菜单，发现新增控件，再从初始页面重放“更多 → 帮助”，核对界面状态、布局与脚本错误。

## 先跑一次

推荐使用 Windows、Node.js 24、npm 和已安装的 Google Chrome。命令行演示不需要模型密钥。若要使用自然语言或 `/qa` 命令，还需要安装 Pi Coding Agent，并确保终端可以运行 `pi.cmd`。

```powershell
git clone https://github.com/stone1524/pi-qa-agent.git
Set-Location pi-qa-agent
npm ci --prefix pi --ignore-scripts
node pi/auto.mjs explore demo
```

控制台输出的 `file` 指向本轮 HTML 报告。报告旁的 `suite.json` 包含生成的操作和断言，`report.json` 包含结构化结果。

启动专用 Pi 会话，扩展只在本次启动时加载。

```powershell
.\pi\start-qa.cmd .
```

进入 Pi 后输入 `/qa explore demo`。也可以说“先观察我的本地测试表单，优先测试必填项和键盘操作，生成用例并复验”。测试自己的项目时，先启动隔离的本机服务，把下面的网址换成实际入口。

```text
/qa scan http://127.0.0.1:3000/
/qa explore http://127.0.0.1:3000/
/qa replay http://127.0.0.1:3000/
```

## 常用工作流

| 目标 | Pi 命令 | 结果 |
| --- | --- | --- |
| 探索并复验 | `/qa explore demo` | 生成用例，发现状态变化，记录失败步骤 |
| 模拟不同用户 | `/qa explore demo keyboard` | 可选新手、键盘、熟练用户或触屏模式 |
| 复验设备矩阵 | `/qa matrix demo` | 在多个浏览器视口执行相同路径 |
| 视觉回归 | `/qa record demo` 后运行 `/qa compare demo` | 创建初态基线，生成差异图和变化比例 |
| 稳定性观察 | `/qa soak demo 120` | 记录每轮耗时、异常、执行器资源和页面 JS 堆 |
| 历史缺陷复验 | `/qa history demo`、`/qa regress demo` | 跟踪修复和再次出现的缺陷 |
| 视觉模型评审 | `/qa vision demo` | 把一张测试画面交给当前 Pi 视觉模型评审 |
| 固定业务验收 | `/qa run save`、`/qa suite ci` | 运行已登记的界面流程和项目检查 |

## 覆盖范围与使用边界

- 网页探索面向隔离的本机测试站点，限定同源读取。请使用合成数据和可重置环境。浏览器会真实点击控件，新的浏览器上下文不会重置后端数据。
- 网页优先按控件语义定位。Windows UI Automation 和 Android UIAutomator 需要登记专用测试目标，默认只读。自绘界面可使用 OCR 和 PNG 模板断言。
- 自动发现的状态变化可以用来检查行为是否稳定。业务正确性需要独立的需求或人工验收。定位器发生变化时会要求复核，遇到歧义停止操作。
- 生成的套件可能包含控件名称和合成输入。视觉对比会在本地保存图片。`/qa vision` 可能向配置的模型服务发送画面并产生费用。共享任何报告前请核对内容。
- 已在 Windows x64、Node.js 24、Pi 1.5.0 和 Chrome 环境中验证网页探索。Android 使用模拟数据验证，Windows 原生自主探索完成了只读合成窗体验证。离线模拟模型测试只验证工具调用和图片传递。

## 开发与验证

在仓库根目录运行以下命令。最后一条使用隔离配置及内存模拟模型，适用于 Windows 上的 Pi 1.5.0。Pi 安装路径不同时可在脚本后传入已安装的 `dist/bundle/cli.js` 绝对路径。

```powershell
node --test "tests/*.test.mjs" "demo/*.test.mjs"
npm --prefix pi test
node pi/checks/offline-rpc.mjs
```

## 文档

- [自主探索、设备设置和回归](docs/autonomous.md)
- [固定界面用例、OCR 和图像断言](docs/pi.md)
- [项目接入、性能预算和持续集成](docs/usage.md)
- [从需求设计验收条件和回归用例](docs/playbook.md)
- [Codex 技能入口](SKILL.md)

## 许可证

本项目采用 [MIT 许可证](LICENSE)。第三方依赖沿用各自的许可证。
