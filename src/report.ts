import { DEFAULT_WEEKLY_TEMPLATE } from "./template";
import { SUMMARY_LIMITS, truncateSummary } from "./text";
import type {
  Category,
  EventProcessingStats,
  RawSourceDump,
  Region,
  SecurityEvent,
  WeeklyReport,
} from "./types";

/** ISO week (UTC)：返回 YYYY-Www 与该周的起止日期（周一至周日） */
export function isoWeek(date: Date): {
  weekId: string;
  from: string;
  to: string;
} {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const dayNum = d.getUTCDay() || 7; // Mon=1..Sun=7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum); // 本周四决定年份
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - 3);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);
  const fmt = (x: Date) => x.toISOString().slice(0, 10);
  return {
    weekId: `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`,
    from: fmt(monday),
    to: fmt(sunday),
  };
}

export function buildReport(
  events: SecurityEvent[],
  now: Date,
  mode: "fixture" | "live",
  processing: EventProcessingStats = {
    rawCount: events.length,
    afterDedupe: events.length,
    filteredByRelevance: 0,
    mergedByUrl: 0,
    mergedByTitle: 0,
    mergedByCve: 0,
  },
): WeeklyReport {
  const { weekId, from, to } = isoWeek(now);
  const byRegion: Record<Region, number> = { domestic: 0, foreign: 0 };
  const byCategory: Record<Category, number> = {
    vuln: 0,
    incident: 0,
    policy: 0,
    other: 0,
  };
  for (const e of events) {
    byRegion[e.region]++;
    byCategory[e.category]++;
  }
  return {
    weekId,
    generatedAt: now.toISOString(),
    range: { from, to },
    mode,
    totalEvents: events.length,
    counts: { byRegion, byCategory },
    processing,
    events,
  };
}

// ---------- 极简模板引擎：{{var}} 与 {{#list}}...{{/list}} 、{{#flag}}...{{/flag}} ----------

type TemplateVars = Record<string, string | boolean | TemplateVars[]>;

function renderBlock(template: string, vars: TemplateVars): string {
  // 列表块 {{#name}}...{{/name}}
  let out = template.replace(
    /\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g,
    (_m, name: string, body: string) => {
      const value = vars[name];
      if (Array.isArray(value)) {
        return value.map((item) => renderBlock(body, item)).join("");
      }
      // 布尔块
      return value ? renderBlock(body, vars) : "";
    },
  );
  // 变量 {{name}}
  out = out.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => {
    const value = vars[name];
    return typeof value === "string" ? value : "";
  });
  return out;
}

const CATEGORY_LABEL: Record<Category, string> = {
  vuln: "漏洞",
  incident: "事件",
  policy: "政策",
  other: "其他",
};
const REGION_LABEL: Record<Region, string> = {
  domestic: "国内",
  foreign: "国外",
};

function esc(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** 用 templates/weekly.md 模板渲染 Markdown 周报 */
export function renderWeeklyMarkdown(
  report: WeeklyReport,
  dumps: RawSourceDump[],
  template: string = DEFAULT_WEEKLY_TEMPLATE,
): string {
  const vars: TemplateVars = {
    weekId: report.weekId,
    generatedAt: report.generatedAt,
    rangeFrom: report.range.from,
    rangeTo: report.range.to,
    modeLabel: report.mode === "fixture" ? "本地 fixture 样本（链接为占位地址，不可访问）" : "真实源抓取",
    totalEvents: String(report.totalEvents),
    countDomestic: String(report.counts.byRegion.domestic),
    countForeign: String(report.counts.byRegion.foreign),
    countVuln: String(report.counts.byCategory.vuln),
    countIncident: String(report.counts.byCategory.incident),
    countPolicy: String(report.counts.byCategory.policy),
    countOther: String(report.counts.byCategory.other),
    rawCount: String(report.processing.rawCount),
    filteredCount: String(report.processing.filteredByRelevance),
    mergedCount: String(
      report.processing.mergedByUrl +
        report.processing.mergedByTitle +
        report.processing.mergedByCve,
    ),
    events: report.events.map((e) => ({
      title: esc(e.title),
      translationStatusPresent: e.translationStatus !== undefined,
      translationStatus:
        e.translationStatus === "translated"
          ? "标题和摘要首句已翻译"
          : e.translationStatus === "failed"
            ? "翻译失败（保留原文）"
            : e.translationStatus === "untranslated"
              ? "未翻译（保留原文）"
              : "",
      originalTitlePresent: Boolean(e.originalTitle && e.originalTitle !== e.title),
      originalTitle: esc(e.originalTitle ?? ""),
      url: e.url,
      cveSuffix: e.cveIds.length ? ` [${e.cveIds.join(", ")}]` : "",
      regionLabel: REGION_LABEL[e.region],
      categoryLabel: CATEGORY_LABEL[e.category],
      source: esc(e.source),
      publishedDate: e.publishedAt ? e.publishedAt.slice(0, 10) : "日期未知",
      summaryPresent: Boolean(e.summary),
      summary: esc(truncateSummary(e.summary, SUMMARY_LIMITS.markdown)),
    })),
    sources: dumps.map((d) => ({
      name: esc(d.sourceName),
      status: d.error ? `失败：${esc(d.error)}` : "成功",
      itemCount: String(d.itemCount),
    })),
  };
  return renderBlock(template, vars);
}

export function reportJson(report: WeeklyReport): string {
  return JSON.stringify(report, null, 2);
}
