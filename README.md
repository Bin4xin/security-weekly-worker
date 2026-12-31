# security-weekly-worker

每周网络安全事件订阅仓库 + PDF 周报的自动化流水线（MVP）。

项目提供 Cloudflare Worker 与 CNB Node CLI 两种运行入口，共用抓取、筛选、翻译、Markdown/JSON/PDF 生成逻辑。Worker 将 PDF 存入 R2 并发布到 Cloudflare Artifacts；CNB 每周定时运行 live CLI，将按周归档的 Markdown、JSON、PDF 和源数据提交到当前源码仓库。

## 目录结构

```
├── .cnb.yml                # CNB：每周一 09:00（上海时间）抓取并提交周报
├── cloudflare.config.ts    # Worker 配置：ARTIFACTS / REPORTS_BUCKET 绑定 + 每周 Cron（仅配置，不部署）
├── src/
│   ├── index.ts            # scheduled handler + 本地测试入口（/run、/reports/*、/admin/*）
│   ├── pipeline.ts         # 流水线编排
│   ├── generate.ts         # Worker 与 Node CLI 共用的报告生成核心
│   ├── sources.ts          # 可配置源列表（新增数据源改这里）
│   ├── fetch.ts            # 抓取与限速（串行 + 最小间隔 + 超时 + 单源失败隔离）
│   ├── normalize.ts        # 安全相关性筛选 + canonical URL / 标题哈希 / CVE 去重 + 分类
│   ├── translate.ts        # 可选翻译 provider、R2 缓存及原文回退
│   ├── report.ts           # ISO 周计算、JSON/Markdown 生成、极简模板引擎
│   ├── template.ts         # 内嵌模板常量（与 templates/weekly.md 保持一致，测试断言）
│   ├── pdf.ts              # pdf-lib 生成 PDF（无 headless browser / 容器 / ffmpeg）
│   ├── pdf-layout.ts       # PDF 版式、字体、间距、颜色配置
│   ├── artifacts.ts        # Artifacts 仓库创建 + isomorphic-git 提交推送
│   ├── memory-fs.ts        # 内存文件系统（供 isomorphic-git 在 Worker 内使用）
│   ├── fixtures.ts         # 本地 fixture 样本数据
│   └── types.ts            # 类型定义
├── templates/weekly.md     # 周报模板（{{var}} + {{#list}}...{{/list}} 语法）
├── fixtures/               # RSS/Atom 样本与 PDF 截图基线
├── scripts/
│   ├── local-test.mjs      # 纯 Node 本地验证（不起 dev server、不需要任何凭证）
│   ├── generate-weekly.mjs # Node CLI：真实抓取/生成，CNB Cron 负责提交报告
│   └── verify-remote.sh    # 真实 Cloudflare 端到端验证（需先 cf auth login）
├── assets/font.ttf         # Noto Sans SC 子集（OFL 许可，GB2312+ASCII），PDF 中文渲染用
└── out/                    # local-test 与 CLI 的本地输出（git 忽略）
```

## 本地运行与测试

```sh
npm install
npm run typecheck        # tsc --noEmit
npm run test:node        # 纯 Node：解析/过滤/去重/翻译 mock/模板/PDF 截图回归，输出写入 out/
npm run report:fixture -- --now 2026-12-30T01:00:00Z # fixture CLI 冒烟，写入 out/
npm run report:live -- --output-dir out              # 手动实时抓取，不提交 Git
```

### CNB 每周定时生成

仓库根目录的 `.cnb.yml` 在 `main` 分支配置每周一 **09:00（Asia/Shanghai）** 运行，依次安装依赖、执行类型检查与本地回归，再用 live 模式生成 Markdown、JSON、PDF 和每源抓取结果。报告按周写入并提交到当前源码仓库：

- `reports/YYYY-Www.md`
- `reports/YYYY-Www.pdf`
- `data/events/YYYY-Www.json`
- `data/raw/YYYY-Www/<source-id>.json`

CLI 默认写到被忽略的 `out/`，不会提交；CNB 配置显式指定仓库根目录并传 `--push`。发布保护要求 `CNB_IS_CRONEVENT=true`、存在临时 `CNB_TOKEN`、输出目录为仓库根目录、index 无既有暂存改动，且 `origin` 的 HTTPS 主机和路径与 CNB 注入的当前仓库信息完全一致。凭证仅通过临时 Git askpass 子进程读取，不写入 remote URL、Git 配置或日志。当前 `.cnb.yml` 只声明定时事件，没有 `push` 事件，不会因报告提交触发自身循环。

本地手动运行 live CLI 只生成文件，不会推送：

```sh
npm run report:live -- --output-dir out
```

### GitHub Actions 运行与验证

`.github/workflows/weekly-report.yml` 会在相关代码推送到 `main`、手动触发以及每周一 **09:00（Asia/Shanghai，UTC 01:00）** 时运行。它执行类型检查和测试，再进行 live 抓取；在 `main` 上会把当周 Markdown、PDF、事件 JSON 和每源原始抓取结果提交回仓库，即使部分源失败也保留报告。若任一源失败，Action 会标红并在运行摘要中列出每源状态；同一批输出另作为 Actions artifact 保存 30 天。可在仓库的 **Actions → Weekly security report** 中查看运行日志并下载 artifact。用它和 CNB 对比时，请以各源 raw JSON 中的状态为准；GitHub Runner 与 CNB 的网络出口可能不同。

翻译仍是可选项。若需在 CNB 打开翻译，应把 `TRANSLATION_API_URL`、`TRANSLATION_API_KEY` 和可选 `TRANSLATION_MODEL` 放在受限的 CNB 密钥仓库，并通过 `.cnb.yml` 的 `imports` 引入；不要把 key 提交到源码仓库。CNB 定时任务以最后修改定时配置的用户身份运行，`CNB_TOKEN` 默认仅可访问当前仓库。新增的定时配置须推送到 CNB 仓库后才会生效；本次不会自动推送或启动远端任务。

带模拟器的完整 Worker（本地 Artifacts + 本地 R2，均不需要 Cloudflare 凭证，需 git ≥ 2.32）：

```sh
npm run dev              # 即 cf dev，默认端口 8787
```

另开终端：

```sh
# 1) 上传 CJK 字体到（本地模拟）R2，只需一次
curl -X POST http://localhost:8787/admin/upload-font --data-binary @assets/font.ttf

# 2) 手动触发一次周报生成（fixture 数据；Artifacts 走本地模拟器）
curl -X POST http://localhost:8787/run -H "content-type: application/json" \
  -d '{"mode":"fixture"}'

# 3) 从 R2 读回 PDF（本地可验证的读取方式）
curl -o weekly.pdf http://localhost:8787/reports/2026-W53.pdf

# 4) 本地触发 scheduled handler（模拟周一 Cron）
curl "http://localhost:8787/cdn-cgi/local/scheduled"

# 5) clone 本地 Artifacts 仓库验证
RESP=$(curl -X POST http://localhost:8787/admin/read-token -H "content-type: application/json" -d '{"repo":"security-weekly-2026-w53"}')
# 从 RESP 里取 remote 与 token（token 的 ?expires= 前段作为密码），然后：
# git -c http.extraHeader="Authorization: Bearer <token>" clone "<remote>" verify-clone
```

## 如何新增数据源

编辑 `src/sources.ts`，在 `SOURCES` 数组追加一项：

```ts
{
  id: "my-feed",              // 唯一 ID（也用作 data/raw/<id>.json 文件名）
  name: "My Security Feed",   // 显示名
  url: "https://example.com/rss.xml",
  format: "rss",              // "rss"（RSS2.0/Atom 自动嗅探）或 "json"（JSON Feed）
  region: "foreign",          // "domestic" | "国外 foreign"
  defaultCategory: "incident",// "vuln" | "incident" | "policy" | "other"（条目级规则可覆盖）
  securityRelevance: "trusted", // 安全专门源可豁免；综合源设为 "filter"（默认）
  tags: ["news"],
  maxItems: 30,
}
```

约束：只用公开、免登录、允许聚合的源；抓取串行且两次请求间隔 ≥1.5s；只保留标题/摘要/链接，全文版权归原站。

### 安全相关性过滤

- `securityRelevance: "trusted"` 仅用于专门的安全资讯源，直接保留其条目；未指定或设为 `"filter"` 的源必须命中安全关键词规则。Solidot 配置为 `"filter"`。
- 默认关键词规则在 `src/normalize.ts` 的 `DEFAULT_SECURITY_KEYWORDS`，可按项目需求编辑；`SECURITY_RELEVANCE_THRESHOLD` 设置至少需要命中的规则数，默认为 `1`。过滤/去重数量会写入周报统计。
- 当前选择丢弃未命中的条目，不进入事件清单；启发式规则可能漏掉没有安全术语的真实事件，也可能误收含安全关键词的普通资讯。

### 抓取失败处理

- RSS 请求顺序执行，默认 10 秒超时，CISA 与 The Hacker News 的超时放宽到 30 秒；网络错误和 408/425/429/5xx（含 521）最多指数退避重试 1 次。HTTP 403 不重试，因为通常是站点/WAF 明确拒绝；不会通过代理或伪装请求绕过限制。
- XML 解析最多允许 500,000 次实体展开、展开文本最多 500,000 字符，以容纳 CISA 官方 feed 当前的大量 XML 实体引用，同时保留资源上限。格式错误或非 RSS/Atom 响应会明确记为源失败，不再被误记成“成功 0 条”。
- **2026-12-31 本地 live CLI 实测**：CISA 30、Freebuf 20、Solidot 20、Krebs 10、Schneier 10 条解析成功；BleepingComputer 仍 HTTP 403、The Hacker News 两次请求后超时、CNVD 两次均 HTTP 521。此结果来自本地网络，不代表 CNB Runner 出口；CNB 上的 403/521 仍需按其构建日志观察。某个源的 feed 也可能正常返回 0 条，不等同请求失败。

### 可选翻译

翻译默认关闭。配置 OpenAI Chat Completions 兼容的 HTTPS endpoint 和模型，并将 API key 作为 secret 注入：

```sh
TRANSLATION_API_URL=https://translation.example/v1/chat/completions \
TRANSLATION_MODEL=gpt-4o-mini \
npm run dev
```

本地把 `TRANSLATION_API_KEY=...` 放入 `.dev.vars`（该文件已忽略）；部署环境通过 Cloudflare secret 配置同名 secret。不要把 key 放在 `.env.example`、命令参数、remote URL 或日志中。

启用后只翻译国外事件标题和摘要首句；Markdown/PDF 标注翻译状态并显示译文标题对应的原文标题，完整原文也保存在 JSON。Worker 翻译结果以 provider 和 canonical URL 为键缓存在 R2 的 `cache/translations/v1/`，相同源条目重复运行不会重复调用 provider；CNB CLI 当前不保留跨次运行的翻译缓存，重复出现的国外条目可能再次调用 provider。未配置时保留原文并标“未翻译”；调用失败时保留原文并标“翻译失败”。翻译调用仅在显式配置 provider 后发生。

### PDF 版式

默认保留当前样式：A4 纵向、页边距 54pt；标题 20pt、副标题 12pt、条目标题 11pt、正文 10pt、摘要 9pt；无封面/目录，条目按国内/国外分组，摘要最多 4 行；页脚居中显示“第 x 页 / 共 y 页”，文末保留版权声明。所有版式值集中在 `src/pdf-layout.ts` 的 `DEFAULT_PDF_LAYOUT`，也可通过 `generateWeeklyPdf(..., { layout })` 覆盖。`fixtures/pdf-baseline.png` 是当前默认版式截图基线，本地测试将 PDF 渲染截图与其逐像素比较（允许最多 1% 差异）。

## 如何手动触发一次周报生成

- 本地：`POST /run`（body：`{"mode":"fixture"|"live","now":"<ISO 时间>","skipArtifacts":true}`）
- 本地模拟 Cron：`curl "http://localhost:8787/cdn-cgi/local/scheduled"`
- 部署后：Dashboard 的 Cron "Trigger" / `cf workers triggers` 相关命令（本 MVP 未部署，仅供参考）

## 真实 Cloudflare 资源（需认证）

```sh
cf auth login                 # 或 export CLOUDFLARE_API_TOKEN=***（Artifacts: Edit 权限）
cf auth whoami
cf artifacts namespaces list  # 确认 namespace（默认 default）
./scripts/verify-remote.sh    # 端到端：创建真实仓库 → 推送 → 单独 clone 验证
```

生产化部署（本 MVP 明确不做，仅列出）：`cf r2 buckets create security-weekly-reports` → 上传字体 `cf r2 objects put security-weekly-reports fonts/cjk.ttf --file assets/font.ttf` → `cf deploy`（会启用 Cron）。部署前请删除或保护 `/admin/*` 路由。

## 后续向周报仓库推送自己的代码

Artifacts 仓库是标准 Git over HTTPS，凭证是**仓库级 token**（不是 Cloudflare API token）：

```sh
# 用 cf 签发写 token（1 小时有效），不要把 token 写进 remote URL 或 git config
cf artifacts namespaces tokens create default --repo security-weekly-2026-w53 --scope write --ttl 3600

# remote 用仓库的干净 URL；token 通过一次性 header 传入（仅作用于本次命令）
git remote add origin <REPO_REMOTE_URL>
git -c http.extraHeader="Authorization: Bearer <WRITE_TOKEN>" push origin main
```

只读 clone 同理（`--scope read`）。

## 已知限制

- **PDF 字体嵌入**：两个已踩过的坑及对策——(1) pdf-lib 对 CJK TTF 的运行时子集化（`subset: true`）会破坏字形渲染（乱字形），因此固定 `subset: false` 整体嵌入；(2) 字体残留 GSUB 时，ASCII 数字会被 fontkit 排版替换为高 gid 变体，而 pdf-lib 的 /W 宽度表未覆盖，渲染成 “2 0 2 6” 式异常间距，因此 `assets/font.ttf` 在构建期已剥离 GSUB/GPOS/GDEF 等排版表。代价：PDF 约 1.5MB，且部分阅读器的文本复制/提取不完整（无 ToUnicode 表）——**屏幕阅读与打印正常，文本提取受限**。
- 本 MVP 未部署 Worker、未启用真实 Cron、未创建真实云端资源（见验收报告中的阻塞说明）。
- RSS 抓取在部分网络环境/数据中心 IP 下会被源站拒绝（403/521/超时）；有限重试只能缓解临时网络故障，不能解除源站/WAF 的访问限制。单源失败不影响整体，报告会记录最终错误和重试次数。
- 分类规则为关键词启发式，非精确分类；region 以源配置优先。
- 安全相关性过滤同样为关键词启发式；自定义 source 的默认策略是过滤，需为可信安全源显式设为 `securityRelevance: "trusted"`。翻译需要外部 OpenAI-compatible provider 与 secret，译文可能有误；未配置时不会调用外部服务。
- PDF 使用单一字重字体；无 CJK 字体时降级为 Helvetica（中文显示为 `?`）。
- 摘要长度上限集中配置在 `src/text.ts`：抓取/归一化最多 500 字、Markdown 最多 200 字；文本在句界或词界收敛并以“……”提示截断。PDF 按字体实际渲染宽度自适应，摘要最多 4 行。
- 每周一仓库、同周多次运行会追加提交（线性历史）；跨周自动新建仓库。
- CNB 报告保留在源码仓库 Git 历史中，PDF 当前约 1.5MB/周；这是为了在不依赖 Cloudflare R2 的情况下提供可追溯产物，长期使用需留意仓库体积。
- Artifacts 单文件上限 32 MiB；周报数据远低于该值。
- `/admin/*` 路由无鉴权，仅供本地开发，生产部署前必须删除或加认证。
- 未实现：MP4/视频、Containers、Browser Rendering、ffmpeg、邮件订阅（按要求排除）。

## 安全约定

- 凭证只来自环境变量 / `cf auth login` 交互认证 / `.dev.vars`（已被 `.gitignore` 忽略）。
- token 不写入源码、Git 配置、remote URL、日志；Git 操作通过一次性 `http.extraHeader` 传递。
- 不抓取需要登录/付费的源；遵守限速；UA 标明用途。
