#!/usr/bin/env node
/**
 * 本地流水线验证（纯 Node，不依赖 Cloudflare 账号 / 不起 dev server）：
 *   node scripts/local-test.mjs
 *
 * 验证内容：
 * 1. RSS 2.0 / Atom 解析（fixtures/*.xml）
 * 2. 安全相关性过滤、URL/标题/CVE 三级去重、分类
 * 3. 摘要边界、翻译回退/缓存与 PDF layout 配置
 * 4. 模板文件与内嵌模板一致性
 * 5. 周报 JSON + Markdown 生成与 pdf-lib PDF 渲染截图回归
 *
 * 说明：本脚本不触碰任何凭证。Artifacts / R2 的验证在 cf dev 与
 * scripts/verify-remote.sh 中完成。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const { fetchSource, parseFeed } = await import("../src/fetch.ts");
const {
  normalizeAndDedupe,
  extractCveIds,
} = await import("../src/normalize.ts");
const { buildReport, renderWeeklyMarkdown, reportJson, isoWeek } =
  await import("../src/report.ts");
const { DEFAULT_WEEKLY_TEMPLATE } = await import("../src/template.ts");
const { fitSummaryToWidth, generateWeeklyPdf } = await import("../src/pdf.ts");
const { DEFAULT_PDF_LAYOUT } = await import("../src/pdf-layout.ts");
const {
  createHttpTranslationProvider,
  translateEvents,
} = await import("../src/translate.ts");
const { SUMMARY_LIMITS, truncateSummary } = await import("../src/text.ts");
const { fixtureDumps } = await import("../src/fixtures.ts");
const { SOURCES } = await import("../src/sources.ts");

let failures = 0;
function check(name, cond, detail = "") {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.error(`  ✗ ${name} ${detail}`);
  }
}

// ---- 1. 解析 ----
console.log("[1/5] RSS/Atom 解析");
const rss = readFileSync(join(root, "fixtures/sample-rss.xml"), "utf8");
const rssItems = parseFeed(rss, 10);
check("RSS 解析出 2 条（空标题条目被丢弃）", rssItems.length === 2, `got ${rssItems.length}`);
check("RSS 标题正确", rssItems[0]?.title.includes("CVE-2026-12345"));
check("RSS 日期解析为 ISO", rssItems[0]?.publishedAt === "2026-12-28T08:00:00.000Z");
check("RSS HTML 标签已剥离", rssItems[0]?.summary && !rssItems[0].summary.includes("<b>"));

const atom = readFileSync(join(root, "fixtures/sample-atom.xml"), "utf8");
const atomItems = parseFeed(atom, 10);
check("Atom 解析出 1 条", atomItems.length === 1);
check("Atom 链接取自 href", atomItems[0]?.url === "https://example.security/atom/phishing-2026");
const expandedEntitiesXml = `<rss><channel><item><title>Entity expansion test</title><link>https://fixture.invalid/entity</link><description>${"&amp;".repeat(1_200)}</description></item></channel></rss>`;
check(
  "RSS 解析器在安全上限内接受 CISA 风格的实体较多 feed",
  parseFeed(expandedEntitiesXml, 10).length === 1,
);
let transientAttempts = 0;
const transientSource = {
  id: "retry-test",
  name: "Retry test",
  url: "https://fixture.invalid/retry.xml",
  region: "foreign",
  defaultCategory: "incident",
};
const transientResult = await fetchSource(transientSource, {
  retryDelayMs: 0,
  fetchImpl: async () => {
    transientAttempts++;
    if (transientAttempts === 1) return new Response("", { status: 521 });
    return new Response(
      `<rss><channel><item><title>Retry succeeded</title><link>https://fixture.invalid/retry</link></item></channel></rss>`,
    );
  },
});
check(
  "HTTP 521 短暂错误重试一次后成功",
  transientAttempts === 2 &&
    transientResult.itemCount === 1 &&
    !transientResult.error,
);
let forbiddenAttempts = 0;
const forbiddenResult = await fetchSource(transientSource, {
  retryDelayMs: 0,
  fetchImpl: async () => {
    forbiddenAttempts++;
    return new Response("", { status: 403 });
  },
});
check(
  "HTTP 403 不重试，避免对明确拒绝的源重复请求",
  forbiddenAttempts === 1 && forbiddenResult.error === "HTTP 403",
);
const invalidFeed = await fetchSource(transientSource, {
  fetchImpl: async () => new Response("<html>blocked</html>"),
});
check(
  "HTML/格式错误响应被记录为抓取失败而不是成功 0 条",
  invalidFeed.itemCount === 0 &&
    invalidFeed.error === "Response is not an RSS or Atom feed",
);

// ---- 2. 去重 / 归一化 / 分类 ----
console.log("[2/5] 去重 / 归一化 / 分类（fixture 数据）");
const now = new Date("2026-12-30T01:00:00Z");
const dumps = fixtureDumps(now);
const { events, stats } = normalizeAndDedupe(dumps, SOURCES);
check("原始条目 10 条", stats.rawCount === 10, `got ${stats.rawCount}`);
check(
  "去重后 8 条（URL 归并 1 + CVE 归并 1）",
  stats.afterDedupe === 8,
  `got ${stats.afterDedupe} (url=${stats.mergedByUrl} cve=${stats.mergedByCve})`,
);
check("URL 归一化去除了 utm 参数", !events.some((e) => e.url.includes("utm_")));
check(
  "CVE 被提取并大写",
  events.some((e) => e.cveIds.includes("CVE-2026-11111")),
);
check(
  "含 CVE 的条目分类为 vuln",
  events.filter((e) => e.cveIds.length > 0).every((e) => e.category === "vuln"),
);
check(
  "政策类条目识别为 policy",
  events.some((e) => e.category === "policy" && e.title.includes("征求意见")),
);
check(
  "国内/国外均有分布",
  events.some((e) => e.region === "domestic") && events.some((e) => e.region === "foreign"),
);
check("可信安全源保持原有内容", stats.filteredByRelevance === 0);
const broadFeed = {
  sourceId: "solidot",
  sourceName: "Solidot",
  sourceUrl: "https://fixture.invalid/solidot",
  fetchedAt: now.toISOString(),
  itemCount: 3,
  items: [
    {
      title: "World's largest optical telescope completes first dome rotation",
      url: "https://fixture.invalid/solidot/telescope",
      summary: "The observatory completed a mechanical test.",
    },
    {
      title: "Jet lag affects REM sleep duration",
      url: "https://fixture.invalid/solidot/rem",
      summary: "A new study measured sleep patterns.",
    },
    {
      title: "Google Gemini 代码被盗",
      url: "https://fixture.invalid/solidot/gemini",
      summary: "攻击者窃取了相关源代码。",
    },
  ],
};
const filteredFeed = normalizeAndDedupe([broadFeed], SOURCES);
check(
  "综合源过滤望远镜与 REM 睡眠，保留 Gemini 代码被盗",
  filteredFeed.stats.filteredByRelevance === 2 &&
    filteredFeed.events.length === 1 &&
    filteredFeed.events[0]?.title.includes("Gemini"),
  `filtered=${filteredFeed.stats.filteredByRelevance}, events=${filteredFeed.events.length}`,
);
const customKeywordFeed = normalizeAndDedupe([broadFeed], SOURCES, {
  securityKeywords: [/Gemini/i],
  minimumSecurityMatches: 1,
});
check(
  "安全关键词可通过配置覆盖",
  customKeywordFeed.events.length === 1 &&
    customKeywordFeed.events[0]?.title.includes("Gemini"),
);
const twoRuleThresholdFeed = normalizeAndDedupe([broadFeed], SOURCES, {
  securityKeywords: [/Gemini/i, /被盗/i],
  minimumSecurityMatches: 2,
});
check(
  "安全关键词命中阈值可配置",
  twoRuleThresholdFeed.events.length === 1 &&
    twoRuleThresholdFeed.stats.filteredByRelevance === 2,
);
const trustedUnrelatedFeed = normalizeAndDedupe(
  [{ ...broadFeed, sourceId: "cisa-alerts", items: broadFeed.items.slice(0, 1) }],
  SOURCES,
);
check(
  "可信来源白名单豁免关键词筛选",
  trustedUnrelatedFeed.events.length === 1 &&
    trustedUnrelatedFeed.stats.filteredByRelevance === 0,
);
check(
  "CVE 提取接受小写标识并去重",
  extractCveIds("cve-2026-12345 / CVE-2026-12345").join(",") === "CVE-2026-12345",
);
const fields = ["id", "title", "source", "url", "publishedAt", "category", "region", "summary", "cveIds", "tags"];
check(
  "事件结构字段完整",
  events.every((e) => fields.every((f) => f in e)),
);
const linkedinTail = "她提到 LinkedIn 在她步入婚姻过程中发挥了一定作用。";
const linkedinSummary = "网络安全新闻背景".repeat(25).slice(0, 175) + linkedinTail;
check("复现摘要长度为 205 字", Array.from(linkedinSummary).length === 205);
const shortenedSummary = truncateSummary(linkedinSummary, 180);
check(
  "摘要截断保留完整边界且带省略号",
  shortenedSummary.endsWith("她提到……") && !shortenedSummary.endsWith("她提到 L……"),
  shortenedSummary,
);
check(
  "英文句子优先在句界截断",
  truncateSummary("A complete sentence. An unfinished second sentence", 28) ===
    "A complete sentence.",
);
const translationEvent = {
  ...events.find((event) => event.region === "foreign"),
  title: "Google Gemini source code stolen",
  summary: "Attackers stole the source code. The company later disclosed the breach.",
  url: "https://fixture.invalid/security/gemini-stolen",
};
const translationCalls = [];
const translationCacheValues = new Map();
const mockProvider = {
  cacheKey: "mock-translation-v1",
  async translate(text) {
    translationCalls.push(text);
    return `译文：${text}`;
  },
};
const mockCache = {
  async get(key) {
    return translationCacheValues.get(key) ?? null;
  },
  async put(key, value) {
    translationCacheValues.set(key, value);
  },
};
const translatedDuplicates = await translateEvents(
  [translationEvent, { ...translationEvent }],
  { provider: mockProvider, cache: mockCache },
);
check(
  "注入翻译器翻译标题与摘要首句并保留原文",
  translatedDuplicates.stats.translated === 2 &&
    translationCalls.length === 2 &&
    translatedDuplicates.events[0]?.translationStatus === "translated" &&
    translatedDuplicates.events[0]?.originalTitle === translationEvent.title &&
    translatedDuplicates.events[0]?.summary.includes("The company later disclosed"),
);
await translateEvents([translationEvent], { provider: mockProvider, cache: mockCache });
check("同 URL 翻译缓存命中后不重复调用 provider", translationCalls.length === 2);
const untranslated = await translateEvents([translationEvent]);
check(
  "未配置翻译器时保留原文并标记未翻译",
  untranslated.stats.untranslated === 1 &&
    untranslated.events[0]?.translationStatus === "untranslated" &&
    untranslated.events[0]?.title === translationEvent.title,
);
const invalidTranslationConfig = await translateEvents([translationEvent], {
  configurationError: true,
});
check(
  "翻译配置不完整时保留原文并标记失败",
  invalidTranslationConfig.stats.failed === 1 &&
    invalidTranslationConfig.events[0]?.translationStatus === "failed",
);
const failedTranslation = await translateEvents([translationEvent], {
  provider: {
    cacheKey: "mock-failure",
    async translate() {
      throw new Error("mock provider failure");
    },
  },
});
check(
  "翻译失败时回退原文并明确标记",
  failedTranslation.stats.failed === 1 &&
    failedTranslation.events[0]?.translationStatus === "failed" &&
    failedTranslation.events[0]?.title === translationEvent.title,
);
const translatedMarkdown = renderWeeklyMarkdown(
    buildReport(translatedDuplicates.events, now, "live", stats),
    dumps,
    DEFAULT_WEEKLY_TEMPLATE,
);
const untranslatedMarkdown = renderWeeklyMarkdown(
    buildReport(untranslated.events, now, "live", stats),
    dumps,
    DEFAULT_WEEKLY_TEMPLATE,
);
check(
    "Markdown 标注翻译状态并展示原文标题",
    translatedMarkdown.includes("翻译状态：标题和摘要首句已翻译") &&
      translatedMarkdown.includes(`原文标题：${translationEvent.title}`) &&
      untranslatedMarkdown.includes("翻译状态：未翻译（保留原文）"),
);
let capturedAuthorization = "";
const httpProvider = createHttpTranslationProvider(
  "https://translator.invalid/v1/chat/completions",
  "test-key-not-a-real-secret",
  "test-model",
  async (_input, init) => {
    capturedAuthorization = new Headers(init?.headers).get("authorization") ?? "";
    return Response.json({ choices: [{ message: { content: "中文译文" } }] });
  },
);
const httpTranslation = await httpProvider.translate("test headline");
check(
  "HTTP provider 使用 secret header 并解析兼容响应",
  httpTranslation === "中文译文" &&
    capturedAuthorization === "Bearer test-key-not-a-real-secret",
);

// ---- 3. 模板一致性 ----
console.log("[3/5] 模板一致性");
const templateFile = readFileSync(join(root, "templates/weekly.md"), "utf8");
check("templates/weekly.md 与内嵌模板逐字节一致", templateFile === DEFAULT_WEEKLY_TEMPLATE);

// ---- 4. 报告生成 ----
console.log("[4/5] 报告生成（JSON + Markdown）");
const { weekId } = isoWeek(now);
check("ISO 周计算正确 (2026-12-30 -> 2026-W53)", weekId === "2026-W53", `got ${weekId}`);
check(
  "ISO 周跨年正确 (2027-01-04 -> 2027-W01)",
  isoWeek(new Date("2027-01-04T00:00:00Z")).weekId === "2027-W01",
);
const report = buildReport(events, now, "fixture", stats);
const md = renderWeeklyMarkdown(report, dumps, templateFile);
check("Markdown 渲染包含周 ID", md.includes("2026-W53"));
check("Markdown 渲染无残留 {{占位符}}", !md.includes("{{"));
check(
  "Markdown 显示原始、过滤和去重统计",
  md.includes("条目处理：原始 10 / 安全过滤 0 / 重复合并 2"),
);
const markdownWithLongSummary = renderWeeklyMarkdown(
  {
    ...report,
    events: [{ ...report.events[0], summary: linkedinSummary }],
  },
  dumps,
  templateFile,
);
check(
  "Markdown 摘要使用安全截断结果",
  markdownWithLongSummary.includes(
    `摘要：${truncateSummary(linkedinSummary, SUMMARY_LIMITS.markdown)}`,
  ),
);

const outDir = join(root, "out");
mkdirSync(join(outDir, "data/raw"), { recursive: true });
mkdirSync(join(outDir, "reports"), { recursive: true });
for (const d of dumps) {
  writeFileSync(join(outDir, "data/raw", `${d.sourceId}.json`), JSON.stringify(d, null, 2));
}
writeFileSync(join(outDir, "data/events.json"), reportJson(report));
writeFileSync(join(outDir, "reports/weekly.md"), md);
check("out/data/events.json 已写入", existsSync(join(outDir, "data/events.json")));
check("out/reports/weekly.md 已写入", existsSync(join(outDir, "reports/weekly.md")));

// ---- 5. PDF ----
console.log("[5/5] PDF 生成（pdf-lib）");
const fontPath = join(root, "assets/font.ttf");
const fontBytes = existsSync(fontPath) ? new Uint8Array(readFileSync(fontPath)) : null;
console.log(
  fontBytes
    ? `  · 使用 CJK 字体 assets/font.ttf (${fontBytes.byteLength} bytes)`
    : "  · 未找到 assets/font.ttf，使用 Helvetica 降级（中文显示为 ?）",
);
const pdfBytes = await generateWeeklyPdf(report, { fontBytes });
const header = new TextDecoder().decode(pdfBytes.slice(0, 5));
check("PDF 头为 %PDF-", header === "%PDF-");
check("PDF 尺寸 > 1KB", pdfBytes.byteLength > 1024, `${pdfBytes.byteLength}B`);
writeFileSync(join(outDir, "reports", `${report.weekId}.pdf`), pdfBytes);
check(`out/reports/${report.weekId}.pdf 已写入`, true);
if (fontBytes) {
  const probeDoc = await (await import("pdf-lib")).PDFDocument.create();
  probeDoc.registerFontkit((await import("@pdf-lib/fontkit")).default);
  const probeFont = await probeDoc.embedFont(fontBytes, { subset: false });
  const fittedSummary = fitSummaryToWidth(linkedinSummary, probeFont, 220, {
    ...DEFAULT_PDF_LAYOUT,
    summaryMaxLines: 2,
  });
  check(
    "PDF 摘要按渲染宽度收敛且不截断英文单词",
    fittedSummary.endsWith("……") &&
      !fittedSummary.endsWith("她提到 L……") &&
      fittedSummary.length < linkedinSummary.length,
    fittedSummary,
  );
  const customLayout = {
      ...DEFAULT_PDF_LAYOUT,
      page: { ...DEFAULT_PDF_LAYOUT.page, width: 420, height: 595 },
  };
  const customLayoutPdf = await generateWeeklyPdf(report, {
      fontBytes,
      layout: customLayout,
  });
  const { PDFDocument } = await import("pdf-lib");
  const customLayoutDoc = await PDFDocument.load(customLayoutPdf);
  const customPage = customLayoutDoc.getPages()[0];
  check(
      "PDF 页面尺寸由 layout 配置驱动",
      customPage.getWidth() === 420 && customPage.getHeight() === 595,
  );
}

// 渲染回归检查（需要 poppler 的 pdftoppm，不存在则跳过）：
// 防两类回归：
// 1) 乱字形——pdf-lib 对 CJK 字体 subset:true 会破坏字形渲染；
// 2) 数字间距异常——字体残留 GSUB 时数字被替换为高 gid 变体，
//    pdf-lib /W 表未覆盖导致回退全角宽度（"2026-W53" 变成 "2 0 2 6 - W 5 3"）。
try {
  const { execFileSync, execSync } = await import("node:child_process");
  execSync("pdftoppm -v", { stdio: "ignore" });
  const prefix = join(outDir, ".render-check");
  execSync(
    `pdftoppm -png -r 100 '${join(outDir, "reports", `${report.weekId}.pdf`)}' '${prefix}'`,
  );
  const png = readFileSync(`${prefix}-1.png`);
  check("渲染出第一页 PNG", png.length > 1000);
  try {
    const compareScript = [
      "from PIL import Image, ImageChops",
      "import sys",
      "baseline = Image.open(sys.argv[1]).convert('1')",
      "current = Image.open(sys.argv[2]).convert('L').point(lambda p: 255 if p > 200 else 0).convert('1')",
      "if baseline.size != current.size: raise SystemExit('render dimensions differ')",
      "diff = ImageChops.difference(baseline, current)",
      "changed = sum(count for count, value in (diff.getcolors() or []) if value)",
      "ratio = changed / (baseline.width * baseline.height)",
      "print(f'changed pixels: {ratio:.4%}')",
      "raise SystemExit(0 if ratio <= 0.01 else 1)",
    ].join("\n");
    const comparison = execFileSync("python3", [
      "-c",
      compareScript,
      join(root, "fixtures/pdf-baseline.png"),
      `${prefix}-1.png`,
    ]).toString().trim();
    check("PDF 渲染截图与基线差异 ≤ 1%", true, comparison);
    console.log(`  · ${comparison}`);
  } catch (error) {
    if (
      error?.code === "ENOENT" ||
      error?.stderr?.toString().includes("ModuleNotFoundError")
    ) {
      console.log("  · Python/Pillow 不可用，跳过截图基线对比");
    } else {
      check(
        "PDF 渲染截图与基线差异 ≤ 1%",
        false,
        error.stdout?.toString() || error.stderr?.toString(),
      );
    }
  }

  // 间距回归探针：单独渲染 "2026-W53"@16pt，量测渲染宽度
  const probeDoc = await (await import("pdf-lib")).PDFDocument.create();
  probeDoc.registerFontkit((await import("@pdf-lib/fontkit")).default);
  const probeFont = await probeDoc.embedFont(fontBytes, { subset: false });
  const probePage = probeDoc.addPage([300, 80]);
  probePage.drawText("2026-W53", { x: 20, y: 30, size: 16, font: probeFont });
  const probePath = join(outDir, ".probe.pdf");
  writeFileSync(probePath, await probeDoc.save());
  execSync(`pdftoppm -png -r 100 '${probePath}' '${join(outDir, ".probe")}'`);
  const expectedPx = (probeFont.widthOfTextAtSize("2026-W53", 16) * 100) / 72;
  let measured = NaN;
  try {
    const out = execSync(
      `python3 -c "from PIL import Image; import numpy as np; a=np.array(Image.open('${join(outDir, ".probe-1.png")}').convert('L'))<128; c=a.sum(axis=0); nz=np.nonzero(c)[0]; print(nz[-1]-nz[0])"`,
    ).toString().trim();
    measured = Number(out);
  } catch {}
  if (!Number.isNaN(measured)) {
    check(
      `数字间距正常（2026-W53 渲染宽 ${measured}px ≈ 理论 ${expectedPx.toFixed(0)}px）`,
      measured < expectedPx * 1.3,
      `got ${measured}px vs expected ${expectedPx.toFixed(0)}px`,
    );
  } else {
    console.log("  · python3/PIL 不可用，跳过间距量化检查（可目检 out/.probe-1.png）");
  }
} catch {
  console.log("  · 未安装 poppler(pdftoppm)，跳过渲染回归检查");
}

// ---- 6. CNB Node CLI ----
console.log("[6/6] CNB Node CLI");
const { execFileSync, spawnSync } = await import("node:child_process");
const cliOutDir = mkdtempSync(join(outDir, "cnb-cli-smoke-"));
const cliResult = execFileSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "scripts/generate-weekly.mjs",
    "--mode",
    "fixture",
    "--now",
    now.toISOString(),
    "--output-dir",
    cliOutDir,
  ],
  { cwd: root, encoding: "utf8" },
);
const cliJsonPath = join(cliOutDir, "data/events/2026-W53.json");
const cliPdfPath = join(cliOutDir, "reports/2026-W53.pdf");
const cliMarkdownPath = join(cliOutDir, "reports/2026-W53.md");
const cliReport = JSON.parse(readFileSync(cliJsonPath, "utf8"));
check(
  "CLI fixture mode writes weekly JSON, Markdown, PDF, and raw source files",
  cliReport.mode === "fixture" &&
    existsSync(cliMarkdownPath) &&
    readFileSync(cliPdfPath).subarray(0, 5).toString() === "%PDF-" &&
    existsSync(join(cliOutDir, "data/raw/2026-W53/cnvd.json")),
  cliResult,
);
check(
  "CLI fixture report warns that links are placeholders",
  readFileSync(cliMarkdownPath, "utf8").includes("链接为占位地址"),
);
const deniedPushDir = join(outDir, `.cnb-push-denied-${process.pid}`);
const deniedPush = spawnSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "scripts/generate-weekly.mjs",
    "--mode",
    "live",
    "--output-dir",
    deniedPushDir,
    "--push",
  ],
  {
    cwd: root,
    env: { ...process.env, CNB_IS_CRONEVENT: "false" },
    encoding: "utf8",
  },
);
check(
  "CLI refuses Git publish outside a CNB scheduled event before writing",
  deniedPush.status !== 0 &&
    deniedPush.stderr.includes("only allowed from a CNB scheduled event") &&
    !existsSync(deniedPushDir),
  deniedPush.stderr,
);
const mismatchedRemote = spawnSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "scripts/generate-weekly.mjs",
    "--mode",
    "live",
    "--output-dir",
    root,
    "--push",
  ],
  {
    cwd: root,
    env: {
      ...process.env,
      CNB_IS_CRONEVENT: "true",
      CNB_TOKEN: "test-only",
      CNB_WEB_HOST: "untrusted.invalid",
      CNB_REPO_SLUG: "sentinel-seclab/security-weekly-worker",
    },
    encoding: "utf8",
  },
);
check(
  "CLI refuses to send CNB_TOKEN to an origin outside the current CNB repository",
  mismatchedRemote.status !== 0 &&
    mismatchedRemote.stderr.includes("does not match this CNB repository"),
  mismatchedRemote.stderr,
);
rmSync(cliOutDir, { recursive: true, force: true });

console.log("");
if (failures) {
  console.error(`FAILED: ${failures} 项断言未通过`);
  process.exit(1);
}
console.log(`ALL PASS — events=${events.length}, weekId=${report.weekId}, pdf=${pdfBytes.byteLength}B`);
console.log("输出目录：out/（data/events.json、reports/weekly.md、reports/*.pdf）");
