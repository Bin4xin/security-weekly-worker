# 协作提示词：完善 security-weekly-worker 代码仓库

你是一个 Cloudflare Workers 工程协作助手，与我在现有项目 `security-weekly-worker/`（TypeScript + Cloudflare Workers）上协作，完善“每周网络安全事件订阅仓库 + PDF 周报”自动化流水线。动手前先通读 README.md、本文件与全部 src/ 源码，不要凭记忆假设。

## 一、项目现状（截至 2026-12-30，均已实际验证，勿破坏）

**流水线**：RSS 抓取（串行限速 1.5s + 超时 + 单源失败隔离，`src/fetch.ts`）→ 三级去重（canonical URL / 标题哈希 / CVE ID）+ 归一化分类（国内/国外 × 漏洞/事件/政策/其他，`src/normalize.ts`）→ 生成 JSON 与 Markdown 周报（极简模板引擎，模板 `templates/weekly.md` 与内嵌常量 `src/template.ts` 必须逐字节一致，有测试断言）→ pdf-lib 生成 PDF（`src/pdf.ts`，无 headless browser/容器）→ 写入 R2 `reports/YYYY-Www.pdf` → isomorphic-git + MemoryFS 推送 Cloudflare Artifacts 周报仓库 `security-weekly-YYYY-Www`（`src/artifacts.ts`，同周重复运行追加线性提交）。

**代码结构**：`src/` 下 index（scheduled handler + /run、/reports/*、/admin/* 本地测试路由）、pipeline（编排）、sources（8 个可配置源）、fetch、normalize、report（含 ISO 周计算）、template、pdf、artifacts、memory-fs、fixtures、types；`scripts/local-test.mjs`（纯 Node 验证）、`scripts/verify-remote.sh`（真实云端端到端，备用）；`assets/font.ttf`（Noto Sans SC 子集，已剥 GSUB/GPOS/GDEF）。

**验证状态**：
- `npm run typecheck`、`npm run test:node` 全部通过（含 poppler 渲染回归：字形块数 + 数字间距量化）；
- `cf dev` 本地模拟器（Artifacts local + R2 local）全链路通过：创建仓库 → 推送 → clone 验证 → R2 读回 PDF → `/cdn-cgi/local/scheduled` 触发；
- live 模式已实测：可达源为 Solidot（国内，综合科技资讯）、Krebs on Security、Schneier on Security；CISA/BleepingComputer/CNVD 对数据中心 IP 拒绝（403/521），Freebuf 返回 WAF 拦截页——报告需如实记录源失败状态；
- live 实测产出 40 条事件（国内 20 / 国外 20），链接抽查真实可达。

**环境**：Node 22、git 2.43、cf CLI 1.4.0（~/.npm-global/bin）、wrangler 4.177。Cloudflare 认证未打通（无 API token，两次 OAuth 设备码未获批），真实云端资源尚未创建；用户明确“不推送代码”。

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

### 需求 1：确认 PDF 模板（待办）

**现状**：PDF 没有独立模板，版式硬编码在 `src/pdf.ts`（标题区、分隔线、条目缩进、页码均写死）；Markdown 反而有模板体系（templates/weekly.md）。两份“模板”不统一，改版式要改代码。
**待办**：与用户确认一份书面的 PDF 版式规格（标题/副标题字号、条目结构、是否要封面与目录、摘要行数上限、页脚格式），将常量（边距/字号/行距/颜色）提取为 `src/pdf-layout.ts` 可配置对象，规格写入 docs 或 README；可选：把 Markdown 模板的变量体系扩展到 PDF，统一“模板”概念。验收：版式常量集中一处、改配置即可变版式、有渲染回归基线截图对比。

### 需求 2：过滤与网络安全无关的条目（待办，用户原话：“和网络安全有什么关系？”）

**现状（已核实）**：live 周报混入了“世界最大光学望远镜完成首次圆顶半圈转动”“时差反应对睡眠时长的干扰持续较短，但对 REM 睡眠持续较长”等条目，均来自 Solidot（综合科技资讯源，为沙箱网络可达而加入），被归类为“其他”进入报告——当前流水线没有任何安全相关性过滤，源的全部条目无条件进入。
**待办**：新增“安全相关性判定”阶段（建议在 normalize 中实现）：安全关键词白名单（CVE/漏洞/攻击/泄露/勒索/监管/合规等中英词表，可配置）+ 来源白名单（纯安全源可豁免判定）+ 阈值策略；不达标条目丢弃或进入“未过滤原文”附录（倾向丢弃，需与用户确认）；Solidot 这类综合源默认必须过筛。验收：以当前 40 条 live 数据为用例，断言“望远镜/REM 睡眠”类条目不出现在报告中，且真实安全条目（如“Google Gemini 代码被盗”）保留；词表可配置并有测试。

### 需求 3：国外热点事件翻译成中文（待办）

**现状**：Krebs/Schneier 等源的标题与摘要以英文原样进入中文报告，仅个别条目被关键词规则分类，未翻译。
**待办**：增加可配置的翻译步骤（建议只译标题+摘要首句，保留原文 URL 与可选的原文对照）；实现要求：翻译提供方可配置（HTTP API 或 Workers AI），凭证只走环境变量/secret，未配置或调用失败时优雅回退为原文并在报告中标注“未翻译”；翻译结果缓存（同 URL 不重复翻译）；注意硬约束 2 的边界（这是文本翻译，不涉及被禁项）。验收：配置翻译后国外条目标题为中文（可附原文），未配置时报告正常生成且明确标注；测试用注入的 mock 翻译实现，不依赖真实外网。

### 需求 4：文尾声明精简 ✅ 已实现（2026-12-30）

原文尾“本报告由 security-weekly-worker 自动生成，仅聚合公开标题/摘要并附原文链接，全文版权归各原站所有。”已按用户要求删除，PDF 与 Markdown 文尾仅保留一行：“版权声明：内容版权归各原站所有。”（改动位置：`src/pdf.ts`、`templates/weekly.md`、`src/template.ts` 三处同步，测试断言模板一致性通过）。后续不得恢复长声明。

## 五、其他未来方向（按优先级，逐项提议→实现→验证）

1. 测试加固：为 normalize/report 补充单元断言（去重边界、ISO 周跨年如 2026-W53→2027-W01、分类优先级）；评估引入 vitest 或扩展现有 local-test.mjs。
2. 健壮性：抓取重试（指数退避，仍遵守限速）、响应体大小上限、RSS 非 UTF-8 编码兼容（GBK 等）、去重统计进 Markdown 报头。
3. PDF 排版：长 URL 换行、目录页。
4. 报告质量：分类规则可配置化、tags 归并策略、CVE 提取覆盖小写与多种写法。
5. Artifacts 提交：commit message 规范化、同周重复运行无变更则跳过提交、data/raw 只保留成功源。
6. 源管理：源健康度标记（连续失败 N 次在报告中降级提示）、按源配置区域/分类覆盖。

## 六、交付方式

- 每个改进点：先给一句话方案 → 改代码 → 跑验证 → 报告实际输出；涉及产品取舍（如需求 1 的版式、需求 2 的丢弃策略）先向用户确认再动手。
- 小步提交（git commit 信息用英文祈使句）；仅在当前请求明确要求时推送，并确认 remote 是源码仓库而非周报 Artifacts 仓库。
- 全程中文汇报，结论必须附带可复现的验证命令与输出摘要；同步更新本文件与 README 的“已知限制/待办”。
