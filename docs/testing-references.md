# Pi QA 的自动化测试设计参考

优先解决三个问题。点到的是预期控件吗？失败发生在哪一步？这次失败与以往有什么不同？

2026-12-27 查阅下列开源仓库和产品官方文档。星数取自当日 GitHub 页面显示的约数，会随时间变化，仅用于筛选项目。下文说明哪些做法已应用到 Pi QA，以及如何检验。命令和支持范围见[自主探索说明](autonomous.md)。本次未向商业服务上传用例，也未实测这些服务。

## 1. 让 Pi 选择动作，让执行器核对控件

[Stagehand](https://github.com/browserbase/stagehand)（26.4k）的 [observe](https://docs.stagehand.dev/v4/basics/observe) 会返回可供检查和执行的结构化动作。[Playwright](https://github.com/microsoft/playwright)（103.5k）推荐[按角色和可访问名称定位，单元素操作要求唯一匹配](https://playwright.dev/docs/locators)。[mabl](https://help.mabl.com/hc/en-us/articles/19078598947092-Reviewing-auto-heals) 提供自动修复详情、元素历史和误修纠正流程。

按 [WAI-ARIA 1.2](https://www.w3.org/TR/wai-aria-1.2/#aria-labelledby)，有效的 `aria-labelledby` 引用生成的非空名称优先于 `aria-label`。多个引用按[名称计算规则](https://www.w3.org/TR/accname-1.2/#computation-steps)依次处理。

[网页探索器](../pi/auto/explore.mjs)按所属文档或开放的 Shadow DOM 解析常见标签和图片替代文字，遇到身份冲突或重复候选时停止。名称计算只支持常见模式，使用引用标签的测试 ID 会额外核对 Playwright 的角色定位结果。扫描返回可检查行为，Pi 可以在不共享名称的情况下指定优先候选。超出预算时优先安排不同的检查类型。

**验收建议**　让按钮同时具有两种不同的名称来源，核对扫描、重放和历史复验是否指向同一控件。再加入同名按钮，检查是否意外点击了第一个。引用私密区域时检查报告与模型输入有无泄露。

## 2. 定位失败步骤，保留首次异常

[Cypress](https://github.com/cypress-io/cypress)（51.1k）的[重试机制](https://docs.cypress.io/app/core-concepts/retry-ability)允许重查元素和断言，已执行的点击只发生一次。[Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer) 把定位器、耗时和操作前后的快照关联到具体步骤。[Cypress Cloud](https://docs.cypress.io/cloud/features/flaky-test-management) 可以对照同一版本失败与通过的不同尝试。

[报告](../pi/auto/report.mjs)按阶段列出网页步骤、耗时、观察次数、固定诊断和支持的布尔状态预期与实测。默认不采集整页 DOM、输入原文、请求内容或画面。这是本地步骤时间线，无法用 Playwright Trace Viewer 打开。

**验收建议**　延迟显示结果并统计点击次数，每次独立执行只能产生一次点击。再让初探失败、复跑通过，确认两次结果都可查，且首次失败仍影响最终判定。

## 3. 区分首次出现、再次出现和疑似不稳定

[BrowserStack Smart Tags](https://www.browserstack.com/docs/test-reporting-and-analytics/features/smart-tags) 默认用最近五次运行识别新错误与持续出现的相同错误，窗口可以调整。[Datadog Test Optimization](https://docs.datadoghq.com/cicd/features/flaky_tests/) 以同一提交的多次运行中既有通过又有失败来识别不稳定测试。[Sauce Labs Failure Analysis](https://docs.saucelabs.com/insights/failure-analysis/) 按重复出现的失败模式和影响范围排序，并支持返回单次执行查看证据。

Pi 的[缺陷历史](../pi/auto/history.mjs)以目标、设备、模式、步骤及可用的视口信息识别缺陷。[本轮变化](../pi/auto/triage.mjs)基于历史记录的开关状态，失败分组基于步骤与诊断。两者各自保留原始记录。初探和复跑仅在同一设备与模式的同一步结果相反时提示。当前没有基于提交版本的连续采样，不能从累计失败次数计算不稳定率。

**验收建议**　分别构造首次失败、持续失败、修复后重开和同轮结果不一致。缺少可核验的版本信息时只描述观察到的变化。跨设备差异、跨版本修复和环境阻塞均不能直接判成偶发故障。

## 4. 检查交互后才出现的无障碍问题

[Lighthouse](https://github.com/GoogleChrome/lighthouse)（31.4k）的[无障碍审核](https://developer.chrome.com/docs/lighthouse/accessibility/scoring)包括按钮和对话框的可访问名称，人工检查项不计入分数。[axe-core](https://github.com/dequelabs/axe-core)（8.1k）的[结果结构](https://github.com/dequelabs/axe-core/blob/develop/doc/API.md)将明确违规与无法自动判定的项目分开。[Playwright 无障碍测试指南](https://playwright.dev/docs/accessibility-testing)建议在交互后扫描新显示的区域，保留识别问题所需的最少字段。

Pi 使用[本地 axe-core 扫描](../pi/auto/accessibility.mjs)补充已有的键盘和焦点测试。`a11y` 单独检查首屏。在生成用例时启用 `accessibility` 可观察操作后的状态，扫描结果同时显示违规命中次数、不同规则与定位组合数、人工复核项和未扫描范围。自动化结果不能推断页面符合整套 WCAG 标准。

**验收建议**　准备一个初态正常、展开后才出现无名称按钮的页面。检查能否定位到展开后的状态、重复执行是否重复计数，以及无法判定的项是否保留给人工复核。

## 5. 缩短修复后的复验流程

[Playwright 的命令行](https://playwright.dev/docs/test-cli)允许只重跑上次失败项。[Cypress Cloud 的优先编排](https://docs.cypress.io/cloud/features/smart-orchestration/spec-prioritization)会先执行之前失败的测试文件。Pi 已有持久的本地缺陷记录，因此 `retest` 选择目标下所有仍未解决的记录，范围可能跨越多次运行。`regress` 在网页上将未解决记录排在前面，并继续执行已修复记录。

[GitLab 的 JUnit 说明](https://docs.gitlab.com/ci/testing/unit_test_reports/)指出重复名称可能只保留第一条结果，而且报告本身不决定任务退出状态。[JUnit 导出器](../pi/auto/junit.mjs)将设备和操作模式写入用例名称，使用独立的运行状态记录补充整轮阻塞或待复核，并保留 CLI 退出码。

**验收建议**　先制造多个设备上的相同故障，只修复其中一部分。确认 `retest` 不再访问已修复项，`regress` 仍完整回归。用 XML 解析器核对唯一名称、计数和实际退出码。
