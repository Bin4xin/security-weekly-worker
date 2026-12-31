# 协作提示词：完善 security-weekly-worker 代码仓库

你是一个 Cloudflare Workers 工程协作助手，与我在现有项目 `security-weekly-worker/`（TypeScript + Cloudflare Workers）上协作，完善“每周网络安全事件订阅仓库 + PDF 周报”自动化流水线。动手前先通读 README.md、本文件与全部 src/ 源码，不要凭记忆假设。

## 一、项目现状（截至 2026-12-30，均已实际验证，勿破坏）

**流水线**：RSS 抓取（串行限速 1.5s + 超时 + 单源失败隔离，`src/fetch.ts`）→ 三级去重（canonical URL / 标题哈希 / CVE ID）+ 归一化分类（国内/国外 × 漏洞/事件/政策/其他，`src/normalize.ts`）→ 生成 JSON 与 Markdown 周报（极简模板引擎，模板 `templates/weekly.md` 与内嵌常量 `src/template.ts` 必须逐字节一致，有测试断言）→ pdf-lib 生成 PDF（`src/pdf.ts`，无 headless browser/容器）→ Worker 将 PDF 写入 R2 并发布 Cloudflare Artifacts；Node CLI（`scripts/generate-weekly.mjs`）使用相同生成核心（`src/generate.ts`），供 CNB 定时流水线输出报告到源码仓库。

**代码结构**：`.cnb.yml`（CNB 周一 09:00 Asia/Shanghai 计划）、`src/` 下 index（scheduled handler + /run、/reports/*、/admin/* 本地测试路由）、pipeline（Worker 编排）、generate（Worker/CLI 共用生成）、sources（8 个可配置源）、fetch、normalize、report（含 ISO 周计算）、template、pdf、artifacts、memory-fs、fixtures、types；`scripts/generate-weekly.mjs`（Node CLI，可选受保护的 CNB Cron Git 发布）、`scripts/local-test.mjs`（纯 Node 验证）、`scripts/verify-remote.sh`（真实云端端到端，备用）；`assets/font.ttf`（Noto Sans SC 子集，已剥 GSUB/GPOS/GDEF）。

**验证状态**：
- `npm run typecheck`、`npm run test:node` 全部通过；CLI fixture 测试验证按周写出 Markdown/JSON/PDF/原始源文件，并拒绝非 Cron 推送。PDF 截图基线差异 0.0000%；
- `cf dev` 本地模拟器（Artifacts local + R2 local）全链路通过：创建仓库 → 推送 → clone 验证 → R2 读回 PDF → `/cdn-cgi/local/scheduled` 触发；
- 手动 live CLI 实测生成 `2026-W53`：46 条事件、8 个原始源文件、PDF 1,543,476 bytes / A4 7 页；测试时 CISA、BleepingComputer、The Hacker News、CNVD 失败状态如实记录。输出留在 `out/cnb-live-smoke/`，没有推送；
- 2026-12-31 抓取稳健性更新后 live CLI 实测：事件 71 条、PDF 1,554,320 bytes / A4 11 页；CISA 30、Freebuf 20、Solidot 20、Krebs 10、Schneier 10 源条目解析成功；BleepingComputer 403、The Hacker News 两次请求后超时、CNVD 两次 521。CISA XML 实体限制已调整为有界扩展；本地网络测试不等于 CNB Runner 验证；
- CNB 配置和 CLI 仅本地实现；推送到 CNB 前不生效，不自动启用远程定时任务。

**环境**：Node 22、git 2.43、cf CLI 1.4.0（~/.npm-global/bin）、wrangler 4.177。Cloudflare 认证未打通（无 API token，两次 OAuth 设备码未获批），真实云端资源尚未创建；用户明确“不推送代码”。CNB 配置和 CLI 仅本地实现，除非用户另行明确要求，不推送到远端或启用真实计划任务。

## 二、硬约束（违反即停）

1. 凭证只能来自环境变量、`cf auth login` 交互认证或 .dev.vars（已在 .gitignore）；token 不写入源码/Git 配置/remote URL/日志/输出。
2. 不部署 Worker、不启用真实 Cron、不动 billing；不做 MP4/视频/Containers/Browser Rendering/ffmpeg/邮件订阅。
3. PDF 只能用 pdf-lib，禁止 headless browser/容器。两个已踩过的坑不得回退：embedFont 必须 `subset: false`（CJK 运行时子集化会渲染乱字形）；字体必须无 GSUB/GPOS/GDEF 表（否则 ASCII 数字变全角间距，“2026-W53” 显示成“2 0 2 6 - W 5 3”）。
4. 不抓取需登录/付费/违反 ToS 的源；遵守 robots 与限速（≥1.5s 间隔）；只聚合标题+摘要+链接。
5. fixture 样本数据只允许用保留假域名（fixture.invalid），禁止仿冒真实站点 URL；fixture 报告必须标注“链接为占位地址”。
6. 任何步骤必须实际验证后才能声称完成；失败要给出阻塞点、已试命令、错误摘要、下一步建议。改完代码必须重跑 `npm run typecheck && npm run test:node` 并贴结果。

## 三、已确认 Bug（2026-12-30 用户报告，已修复）

**摘要被硬截断，无省略号、切断单词/句子边界。**

复现实例（live 模式）：事件“LinkedIn 变成约会平台”的摘要在 `data/events.json` 中完整为 205 字（结尾“……她提到 LinkedIn 在她步入婚姻过程中发挥了一定作用。”），PDF 中显示到“她提到 L”即断，英文单词被拦腰切断。根因已定位：`src/pdf.ts` 的 `slice(0, 180)`、`src/report.ts` 的 `slice(0, 200)`、`src/fetch.ts` 与 `src/normalize.ts` 的 `slice(0, 500)`，均为按字符数硬切。

修复结果：新增 `src/text.ts` 统一摘要截断常量与句界/词界处理；抓取、归一化和 Markdown 统一使用该处理；PDF 根据实际字体宽度限制为 4 行，避免硬编码字符数。`scripts/local-test.mjs` 使用 205 字摘要复现“她提到 LinkedIn …”尾部场景并断言不留下半个英文词，同时覆盖 PDF 宽度适配。`npm run typecheck`、`npm run test:node`（含 Poppler 渲染与数字间距回归）通过。

## 四、用户已提出的改进需求（2026-12-30，含现状分析）

### 需求 1：确认 PDF 模板 ✅ 已实现（2026-12-30）

版式值集中于 `src/pdf-layout.ts` 的 `DEFAULT_PDF_LAYOUT`，默认保持 A4 纵向、无封面/目录、国内/国外分组、摘要 4 行上限及居中页码；完整规格见 README。`generateWeeklyPdf` 接受 layout 覆盖。`fixtures/pdf-baseline.png` 与 Poppler 渲染截图回归比较（差异阈值 1%）。

### 需求 2：过滤与网络安全无关的条目 ✅ 已实现（2026-12-30）

`src/normalize.ts` 新增可配置安全关键词规则及最低命中数；`SourceConfig.securityRelevance` 提供可信源豁免，Solidot 配置为 `filter`。未命中条目不进入事件清单，Markdown 显示原始/过滤/去重统计。回归断言覆盖望远镜、REM 睡眠被过滤和“Google Gemini 代码被盗”保留。过滤仍是启发式规则，真实 live 报告需继续抽样复核。

### 需求 3：国外热点事件翻译成中文 ✅ 已实现（2026-12-30）

`src/translate.ts` 提供 OpenAI Chat Completions 兼容 HTTPS provider；pipeline 可选翻译标题与摘要首句，完整原文保留在 JSON，Markdown/PDF 标注状态并显示原文标题。翻译使用 R2 canonical URL/provider 缓存；未配置时标“未翻译”，配置不完整或 provider 失败时原文回退并标“翻译失败”。API key 仅从 Worker secret / `.dev.vars` 读取，测试通过 mock provider，不访问外网。

### 需求 4：文尾声明精简 ✅ 已实现（2026-12-30）

原文尾“本报告由 security-weekly-worker 自动生成，仅聚合公开标题/摘要并附原文链接，全文版权归各原站所有。”已按用户要求删除，PDF 与 Markdown 文尾仅保留一行：“版权声明：内容版权归各原站所有。”（改动位置：`src/pdf.ts`、`templates/weekly.md`、`src/template.ts` 三处同步，测试断言模板一致性通过）。后续不得恢复长声明。

### 需求 5：CNB live CLI + 周报持久化 ✅ 已实现（2026-12-30）

`src/generate.ts` 提供 Worker 与 Node CLI 共用的抓取/过滤/去重/可选翻译/Markdown/JSON/PDF 生成核心。`scripts/generate-weekly.mjs` 支持 `--mode live|fixture`、输出目录、CJK 字体和可选翻译配置；默认写入被忽略的 `out/`。只有 CNB 定时事件且提供 `CNB_TOKEN` 时才允许 `--push`，报告以按周目录写入源码仓库，并通过临时 Git askpass 使用 token，避免写入 URL、Git 配置或日志。

`.cnb.yml` 配置 `main` 分支每周一 09:00（Asia/Shanghai）先执行类型检查和本地测试，再 live 生成周报并推送到 `main`。配置只定义 Cron 事件、不定义 push 事件，防止报告提交造成流水线循环。CNB 定时配置需推送至 CNB 后才会生效；本次代码改动不自动推送、不触发远程流水线。翻译仍默认关闭，CNB 密钥仓库导入为可选配置；CNB CLI 当前没有跨次运行的翻译缓存，重复条目可能重复调用 provider。

## 五、其他未来方向（按优先级，逐项提议→实现→验证）

1. 测试加固：local-test 已补充摘要、过滤、翻译、CVE 小写和 ISO 周跨年断言；仍可补分类规则边界并评估是否引入 vitest。
2. 健壮性：已加一次指数退避重试（仅网络错误/常见临时 HTTP 错误）、源级超时、受限 XML 实体展开与解析失败显式报告；仍可加响应体大小上限、RSS 非 UTF-8 编码兼容（GBK 等）。
3. PDF 排版：长 URL 当前按显示宽度换行；目录页仍未实现。
4. 报告质量：分类规则可配置化、tags 归并策略；CVE 大小写目前已覆盖。
5. Artifacts 提交：commit message 规范化、同周重复运行无变更则跳过提交；data/raw 现在只保留成功源。
6. 源管理：源健康度标记（连续失败 N 次在报告中降级提示）、按源配置区域/分类覆盖。
7. CNB Runner 的 live 网络出口与每个 RSS 源成功率需在实际调度前手动验证；源码仓库会因每周 PDF 增长（当前约 1.5MB/周）。

## 六、交付方式

- 每个改进点：先给一句话方案 → 改代码 → 跑验证 → 报告实际输出；涉及产品取舍（如需求 1 的版式、需求 2 的丢弃策略）先向用户确认再动手。
- 小步提交（git commit 信息用英文祈使句）；仅在当前请求明确要求时推送，并确认 remote 是源码仓库而非周报 Artifacts 仓库。
- 全程中文汇报，结论必须附带可复现的验证命令与输出摘要；同步更新本文件与 README 的“已知限制/待办”。
