import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { DEFAULT_PDF_LAYOUT, type PdfColor, type PdfLayout } from "./pdf-layout";
import { truncateSummary } from "./text";
import type { WeeklyReport } from "./types";

/**
 * PDF 生成：pdf-lib 纯 JS 实现，不使用 headless browser / 容器 / ffmpeg。
 *
 * 中文字体策略（按优先级）：
 * 1. 调用方显式传入 fontBytes（本地测试脚本从磁盘注入）；
 * 2. R2 中预置的 fonts/cjk.ttf（用 cf r2 或 /admin/upload-font 上传一次）；
 * 3. 都没有时退回 Helvetica + WinAnsi，非拉丁字符替换为 "?" 并标注。
 *
 * 重要：embedFont 必须 subset: false。pdf-lib 对 CJK TTF 的运行时子集化
 * 会破坏 glyf 数据，渲染出乱字形（文本层可复制但人类不可读）。
 * 字体在构建期已用 fonttools 预子集化（GB2312+ASCII），整体嵌入。
 *
 * 重要：字体必须剥离 OpenType 排版表（GSUB/GPOS/GDEF，见 assets/font.ttf
 * 的生成方式）。否则 fontkit 排版会把 ASCII 数字上下文替换为高 gid 变体，
 * 而 pdf-lib 的 /W 宽度表未覆盖这些 gid，查看器回退默认宽度，
 * 渲染出 "2 0 2 6 - W 5 3" 式的异常间距。
 */

export const FONT_R2_KEY = "fonts/cjk.ttf";

export interface PdfOptions {
  fontBytes?: Uint8Array | ArrayBuffer | null;
  fontName?: string;
  layout?: PdfLayout;
}

interface Ctx {
  doc: PDFDocument;
  page: PDFPage;
  font: PDFFont;
  bold: PDFFont;
  y: number;
  width: number;
  height: number;
  margin: number;
  unicodeSafe: boolean;
  layout: PdfLayout;
}

function sanitize(text: string, unicodeSafe: boolean): string {
  if (unicodeSafe) return text;
  // WinAnsi 无法编码的字符替换为 "?"
  return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
}

function ensureSpace(ctx: Ctx, needed: number): void {
  if (ctx.y - needed < ctx.margin + ctx.layout.page.footerReserve) {
    ctx.page = ctx.doc.addPage([ctx.width, ctx.height]);
    ctx.y = ctx.height - ctx.margin;
  }
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let current = "";
  // 按字符换行以兼容 CJK
  for (const ch of text) {
    if (ch === "\n") {
      lines.push(current);
      current = "";
      continue;
    }
    const candidate = current + ch;
    let w: number;
    try {
      w = font.widthOfTextAtSize(candidate, size);
    } catch {
      w = maxWidth + 1;
    }
    if (w > maxWidth && current) {
      lines.push(current);
      current = ch;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function fitSummaryToWidth(
  text: string,
  font: PDFFont,
  maxWidth: number,
  layout: PdfLayout = DEFAULT_PDF_LAYOUT,
): string {
  if (wrapText(text, font, layout.typography.summary, maxWidth).length <= layout.summaryMaxLines) {
    return text;
  }

  for (let limit = Array.from(text).length - 1; limit > 0; limit--) {
    const candidate = truncateSummary(text, limit);
    if (
      wrapText(candidate, font, layout.typography.summary, maxWidth).length <=
      layout.summaryMaxLines
    ) {
      return candidate;
    }
  }
  return "……";
}

function drawText(
  ctx: Ctx,
  text: string,
  opts: {
    size?: number;
    bold?: boolean;
    indent?: number;
    color?: [number, number, number];
    lineGap?: number;
  } = {},
): void {
  const size = opts.size ?? ctx.layout.typography.body;
  const font = opts.bold ? ctx.bold : ctx.font;
  const indent = opts.indent ?? 0;
  const color = opts.color ?? ctx.layout.colors.body;
  const gap = opts.lineGap ?? ctx.layout.lineGap.body;
  const maxWidth = ctx.width - ctx.margin * 2 - indent;
  const safe = sanitize(text, ctx.unicodeSafe);
  let lines: string[];
  try {
    lines = wrapText(safe, font, size, maxWidth);
  } catch {
    lines = [safe];
  }
  for (const line of lines) {
    ensureSpace(ctx, size * gap);
    try {
      ctx.page.drawText(line, {
        x: ctx.margin + indent,
        y: ctx.y,
        size,
        font,
        color: rgb(color[0], color[1], color[2]),
      });
    } catch {
      ctx.page.drawText(sanitize(line, false), {
        x: ctx.margin + indent,
        y: ctx.y,
        size,
        font,
        color: rgb(color[0], color[1], color[2]),
      });
    }
    ctx.y -= size * gap;
  }
}

/** 水平分隔线 */
function drawRule(ctx: Ctx, color: PdfColor = ctx.layout.colors.rule): void {
  ensureSpace(ctx, 12);
  ctx.page.drawLine({
    start: { x: ctx.margin, y: ctx.y },
    end: { x: ctx.width - ctx.margin, y: ctx.y },
    thickness: ctx.layout.spacing.ruleThickness,
    color: rgb(color[0], color[1], color[2]),
  });
  ctx.y -= ctx.layout.spacing.ruleAfter;
}

export async function generateWeeklyPdf(
  report: WeeklyReport,
  opts: PdfOptions = {},
): Promise<Uint8Array> {
  const layout = opts.layout ?? DEFAULT_PDF_LAYOUT;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`Security Weekly ${report.weekId}`);
  doc.setCreator("security-weekly-worker (pdf-lib)");
  doc.setCreationDate(new Date(report.generatedAt));

  let font: PDFFont;
  let bold: PDFFont;
  let unicodeSafe = false;

  if (opts.fontBytes) {
    try {
      const bytes =
        opts.fontBytes instanceof Uint8Array
          ? opts.fontBytes
          : new Uint8Array(opts.fontBytes);
      // 注意：必须 subset: false（见文件头注释）
      font = await doc.embedFont(bytes, { subset: false });
      bold = font; // 单一字重；MVP 简化
      unicodeSafe = true;
    } catch {
      font = await doc.embedFont(StandardFonts.Helvetica);
      bold = await doc.embedFont(StandardFonts.HelveticaBold);
    }
  } else {
    font = await doc.embedFont(StandardFonts.Helvetica);
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  }

  const page = doc.addPage([layout.page.width, layout.page.height]);
  const ctx: Ctx = {
    doc,
    page,
    font,
    bold,
    y: layout.page.height - layout.page.top,
    width: layout.page.width,
    height: layout.page.height,
    margin: layout.page.margin,
    unicodeSafe,
    layout,
  };

  // ---- 标题区 ----
  drawText(ctx, `网络安全事件周报`, { size: layout.typography.title, bold: true });
  drawText(ctx, `${report.weekId} · 报告周期 ${report.range.from} ~ ${report.range.to} (UTC)`, {
    size: layout.typography.subtitle,
    color: layout.colors.subtitle,
  });
  ctx.y -= layout.spacing.titleAfter;
  drawRule(ctx, layout.colors.strongRule);

  drawText(ctx, `生成时间：${report.generatedAt}（UTC）`, {
    size: layout.typography.metadata,
    color: layout.colors.metadata,
  });
  drawText(
    ctx,
    `数据模式：${report.mode === "fixture" ? "本地 fixture 样本（链接为占位地址，不可访问）" : "真实源抓取"}`,
    { size: layout.typography.metadata, color: layout.colors.metadata },
  );
  drawText(
    ctx,
    `事件总数：${report.totalEvents}（国内 ${report.counts.byRegion.domestic} / 国外 ${report.counts.byRegion.foreign}）`,
    { size: layout.typography.body },
  );
  drawText(
    ctx,
    `分类统计：漏洞 ${report.counts.byCategory.vuln} · 事件 ${report.counts.byCategory.incident} · 政策 ${report.counts.byCategory.policy} · 其他 ${report.counts.byCategory.other}`,
    { size: layout.typography.body },
  );
  if (!unicodeSafe) {
    drawText(ctx, "[!] 未加载 CJK 字体，中文显示为 ?。上传字体到 R2 fonts/cjk.ttf 可修复。", {
      size: layout.typography.metadata,
      color: layout.colors.warning,
    });
  }
  ctx.y -= layout.spacing.statsBeforeRule;
  drawRule(ctx);

  const CATEGORY_LABEL = {
    vuln: "漏洞",
    incident: "事件",
    policy: "政策",
    other: "其他",
  } as const;

  // ---- 正文：国内 / 国外 ----
  for (const region of ["domestic", "foreign"] as const) {
    const regionEvents = report.events.filter((e) => e.region === region);
    drawText(ctx, region === "domestic" ? "一、国内" : "二、国外", {
      size: layout.typography.regionTitle,
      bold: true,
    });
    ctx.y -= layout.spacing.regionTitleAfter;
    if (regionEvents.length === 0) {
      drawText(ctx, "（本周无条目）", {
        size: layout.typography.body,
        indent: layout.indent.emptyRegion,
        color: layout.colors.empty,
      });
      ctx.y -= layout.spacing.emptyRegionAfter;
      continue;
    }
    let i = 1;
    for (const e of regionEvents) {
      const date = e.publishedAt ? e.publishedAt.slice(0, 10) : "日期未知";
      const cve = e.cveIds.length ? ` [${e.cveIds.join(", ")}]` : "";
      drawText(ctx, `${i}.【${CATEGORY_LABEL[e.category]}】${e.title}${cve}`, {
        size: layout.typography.eventTitle,
        bold: true,
        indent: layout.indent.eventTitle,
        lineGap: layout.lineGap.eventTitle,
      });
      drawText(ctx, `来源：${e.source} · 发布：${date}`, {
        size: layout.typography.source,
        indent: layout.indent.eventDetails,
        color: layout.colors.muted,
      });
      if (e.translationStatus) {
        const status =
          e.translationStatus === "translated"
            ? "标题和摘要首句已翻译"
            : e.translationStatus === "failed"
              ? "翻译失败，保留原文"
              : "未翻译，保留原文";
        const original =
          e.originalTitle && e.originalTitle !== e.title
            ? `；原文标题：${e.originalTitle}`
            : "";
        drawText(ctx, `翻译状态：${status}${original}`, {
          size: layout.typography.source,
          indent: layout.indent.eventDetails,
          color: layout.colors.muted,
        });
      }
      if (e.summary) {
        const summaryLabel = "摘要：";
        const summaryWidth =
          ctx.width -
          ctx.margin * 2 -
          layout.indent.eventDetails -
          font.widthOfTextAtSize(sanitize(summaryLabel, unicodeSafe), layout.typography.summary);
        const summary = fitSummaryToWidth(e.summary, font, summaryWidth, layout);
        drawText(ctx, `${summaryLabel}${summary}`, {
          size: layout.typography.summary,
          indent: layout.indent.eventDetails,
          lineGap: layout.lineGap.summary,
        });
      }
      drawText(ctx, `链接：${e.url}`, {
        size: layout.typography.link,
        indent: layout.indent.eventDetails,
        color: layout.colors.link,
      });
      ctx.y -= layout.spacing.eventAfter;
      i++;
    }
    ctx.y -= layout.spacing.regionAfter;
  }

  drawRule(ctx);
  drawText(ctx, "版权声明：内容版权归各原站所有。", {
    size: layout.typography.footer,
    color: layout.colors.copyright,
  });

  // ---- 页码 ----
  const pages = doc.getPages();
  for (let p = 0; p < pages.length; p++) {
    const label = unicodeSafe
      ? `第 ${p + 1} 页 / 共 ${pages.length} 页`
      : `Page ${p + 1} / ${pages.length}`;
    const size = layout.typography.footer;
    const w = font.widthOfTextAtSize(sanitize(label, unicodeSafe), size);
    pages[p]!.drawText(sanitize(label, unicodeSafe), {
      x: (layout.page.width - w) / 2,
      y: layout.page.footerY,
      size,
      font,
      color: rgb(...layout.colors.footer),
    });
  }

  return doc.save();
}
