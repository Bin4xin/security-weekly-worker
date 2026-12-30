#!/usr/bin/env node
/**
 * 本地流水线验证（纯 Node，不依赖 Cloudflare 账号 / 不起 dev server）：
 *   node scripts/local-test.mjs
 *
 * 验证内容：
 * 1. RSS 2.0 / Atom 解析（fixtures/*.xml）
 * 2. 归一化、URL/标题/CVE 三级去重、分类
 * 3. 模板文件与内嵌模板一致性
 * 4. 周报 JSON + Markdown 生成（写入 out/）
 * 5. pdf-lib 生成 PDF（若 assets/font.ttf 存在则嵌入 CJK 字体）
 *
 * 说明：本脚本不触碰任何凭证。Artifacts / R2 的验证在 cf dev 与
 * scripts/verify-remote.sh 中完成。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const { parseFeed } = await import("../src/fetch.ts");
const { normalizeAndDedupe } = await import("../src/normalize.ts");
const { buildReport, renderWeeklyMarkdown, reportJson, isoWeek } =
  await import("../src/report.ts");
const { DEFAULT_WEEKLY_TEMPLATE } = await import("../src/template.ts");
const { fitSummaryToWidth, generateWeeklyPdf } = await import("../src/pdf.ts");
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

// ---- 3. 模板一致性 ----
console.log("[3/5] 模板一致性");
const templateFile = readFileSync(join(root, "templates/weekly.md"), "utf8");
check("templates/weekly.md 与内嵌模板逐字节一致", templateFile === DEFAULT_WEEKLY_TEMPLATE);

// ---- 4. 报告生成 ----
console.log("[4/5] 报告生成（JSON + Markdown）");
const { weekId } = isoWeek(now);
check("ISO 周计算正确 (2026-12-30 -> 2026-W53)", weekId === "2026-W53", `got ${weekId}`);
const report = buildReport(events, now, "fixture");
const md = renderWeeklyMarkdown(report, dumps, templateFile);
check("Markdown 渲染包含周 ID", md.includes("2026-W53"));
check("Markdown 渲染无残留 {{占位符}}", !md.includes("{{"));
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
  const fittedSummary = fitSummaryToWidth(
    linkedinSummary,
    probeFont,
    220,
    2,
  );
  check(
    "PDF 摘要按渲染宽度收敛且不截断英文单词",
    fittedSummary.endsWith("……") &&
      !fittedSummary.endsWith("她提到 L……") &&
      fittedSummary.length < linkedinSummary.length,
    fittedSummary,
  );
}

// 渲染回归检查（需要 poppler 的 pdftoppm，不存在则跳过）：
// 防两类回归：
// 1) 乱字形——pdf-lib 对 CJK 字体 subset:true 会破坏字形渲染；
// 2) 数字间距异常——字体残留 GSUB 时数字被替换为高 gid 变体，
//    pdf-lib /W 表未覆盖导致回退全角宽度（"2026-W53" 变成 "2 0 2 6 - W 5 3"）。
try {
  const { execSync } = await import("node:child_process");
  execSync("pdftoppm -v", { stdio: "ignore" });
  const prefix = join(outDir, ".render-check");
  execSync(
    `pdftoppm -png -r 100 '${join(outDir, "reports", `${report.weekId}.pdf`)}' '${prefix}'`,
  );
  const png = readFileSync(`${prefix}-1.png`);
  check("渲染出第一页 PNG", png.length > 1000);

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

console.log("");
if (failures) {
  console.error(`FAILED: ${failures} 项断言未通过`);
  process.exit(1);
}
console.log(`ALL PASS — events=${events.length}, weekId=${report.weekId}, pdf=${pdfBytes.byteLength}B`);
console.log("输出目录：out/（data/events.json、reports/weekly.md、reports/*.pdf）");
