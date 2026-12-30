import { publishWeeklyRepo, weeklyRepoName, type RepoFile } from "./artifacts";
import { fetchAllSources } from "./fetch";
import { fixtureDumps } from "./fixtures";
import { normalizeAndDedupe } from "./normalize";
import { FONT_R2_KEY, generateWeeklyPdf } from "./pdf";
import {
  buildReport,
  renderWeeklyMarkdown,
  reportJson,
} from "./report";
import { SOURCES } from "./sources";
import { DEFAULT_WEEKLY_TEMPLATE } from "./template";
import type { Env, RawSourceDump } from "./types";

export interface PipelineOptions {
  mode: "fixture" | "live";
  /** 覆盖"现在"（ISO 时间字符串），便于复现某周 */
  now?: string;
  /** 跳过 Artifacts 发布（仅本地调试 PDF/R2 时用） */
  skipArtifacts?: boolean;
  /** 覆盖源列表（测试注入） */
  sources?: typeof SOURCES;
  /** 直接注入抓取结果（测试用） */
  dumpsOverride?: RawSourceDump[];
}

export interface PipelineResult {
  ok: boolean;
  weekId: string;
  mode: string;
  eventCount: number;
  dedupe: {
    rawCount: number;
    afterDedupe: number;
    mergedByUrl: number;
    mergedByTitle: number;
    mergedByCve: number;
  };
  sources: Array<{ id: string; count: number; error?: string }>;
  files: { eventsJson: string; weeklyMd: string; pdfPath: string };
  pdfSizeBytes: number;
  artifacts:
    | {
        repoName: string;
        remote: string;
        created: boolean;
        commitOid: string;
        files: string[];
      }
    | { skipped: true }
    | { error: string };
}

const REPO_README = (weekId: string, from: string, to: string) => {
  return `# 网络安全事件周报 ${weekId}

本仓库由 security-weekly-worker 自动生成，覆盖 ${from} ~ ${to}（UTC）的公开网络安全资讯。

## 目录结构

- \`data/raw/*.json\` — 各数据源的原始抓取结果
- \`data/events.json\` — 去重、归一化、分类后的结构化事件
- \`reports/weekly.md\` — Markdown 周报
- \`templates/weekly.md\` — 周报模板
- \`scripts/\` — 生成与校验脚本

PDF 周报为二进制产物，存放在 R2（\`reports/${weekId}.pdf\`），不进入 Git 仓库。

## 说明

内容仅聚合公开标题/摘要并附原文链接，全文版权归各原站所有。
`;
};

const REGENERATE_SCRIPT = `#!/usr/bin/env node
// 在仓库根目录校验 data/events.json 的基本结构。
// 重新生成周报请在 Worker 项目里触发 POST /run（见项目 README）。
import { readFileSync } from "node:fs";

const report = JSON.parse(readFileSync(new URL("../data/events.json", import.meta.url)));
const required = ["id", "title", "source", "url", "publishedAt", "category", "region", "summary", "cveIds", "tags"];
let bad = 0;
for (const e of report.events ?? []) {
  for (const k of required) {
    if (!(k in e)) { console.error("missing field", k, "in", e.id ?? e.url); bad++; }
  }
}
console.log(\`events: \${report.events?.length ?? 0}, week: \${report.weekId}, invalid: \${bad}\`);
process.exit(bad ? 1 : 0);
`;

export async function runWeeklyPipeline(
  env: Env,
  opts: PipelineOptions,
): Promise<PipelineResult> {
  const now = opts.now ? new Date(opts.now) : new Date();
  const sources = opts.sources ?? SOURCES;

  // 1. 抓取（fixture 或真实源）
  const dumps =
    opts.dumpsOverride ??
    (opts.mode === "fixture"
      ? fixtureDumps(now)
      : await fetchAllSources(sources));

  // 2. 归一化 + 去重 + 分类
  const { events, stats } = normalizeAndDedupe(dumps, sources);

  // 3. 报告（JSON + Markdown）
  const report = buildReport(events, now, opts.mode);
  const eventsJson = reportJson(report);
  const weeklyMd = renderWeeklyMarkdown(report, dumps, DEFAULT_WEEKLY_TEMPLATE);

  // 4. PDF（pdf-lib；CJK 字体优先从 R2 读取）
  let fontBytes: Uint8Array | null = null;
  try {
    const fontObj = await env.REPORTS_BUCKET.get(FONT_R2_KEY);
    if (fontObj) fontBytes = new Uint8Array(await fontObj.arrayBuffer());
  } catch {
    // R2 不可用时仍生成 PDF（无 CJK 字体会降级，见 pdf.ts）
  }
  const pdfBytes = await generateWeeklyPdf(report, { fontBytes });
  const pdfPath = `reports/${report.weekId}.pdf`;
  await env.REPORTS_BUCKET.put(pdfPath, pdfBytes, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: {
      weekId: report.weekId,
      generatedAt: report.generatedAt,
      mode: opts.mode,
    },
  });

  // 5. Artifacts 周报仓库
  const repoName = weeklyRepoName(report.weekId);
  let artifactsResult: PipelineResult["artifacts"];
  if (opts.skipArtifacts) {
    artifactsResult = { skipped: true };
  } else {
    try {
      const files: RepoFile[] = [
        {
          path: "README.md",
          content: REPO_README(report.weekId, report.range.from, report.range.to),
        },
        ...dumps.map((d) => ({
          path: `data/raw/${d.sourceId}.json`,
          content: JSON.stringify(d, null, 2),
        })),
        { path: "data/events.json", content: eventsJson },
        { path: "reports/weekly.md", content: weeklyMd },
        { path: "templates/weekly.md", content: DEFAULT_WEEKLY_TEMPLATE },
        { path: "scripts/validate-events.mjs", content: REGENERATE_SCRIPT },
        {
          path: "scripts/regenerate.md",
          content:
            "# 重新生成\n\n周报由 security-weekly-worker 生成。手动触发方式见该项目的 README（POST /run 或 cf dev 的 /__scheduled）。\n",
        },
      ];
      const published = await publishWeeklyRepo(
        env.ARTIFACTS,
        repoName,
        files,
        `feat: weekly digest ${report.weekId} (${events.length} events, ${opts.mode})`,
      );
      artifactsResult = {
        repoName: published.repoName,
        remote: published.remote,
        created: published.created,
        commitOid: published.commitOid,
        files: published.files,
      };
    } catch (err) {
      artifactsResult = {
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    ok: true,
    weekId: report.weekId,
    mode: opts.mode,
    eventCount: events.length,
    dedupe: stats,
    sources: dumps.map((d) => ({
      id: d.sourceId,
      count: d.itemCount,
      ...(d.error ? { error: d.error } : {}),
    })),
    files: {
      eventsJson: "data/events.json",
      weeklyMd: "reports/weekly.md",
      pdfPath,
    },
    pdfSizeBytes: pdfBytes.byteLength,
    artifacts: artifactsResult,
  };
}
