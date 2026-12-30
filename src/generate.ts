import { fetchAllSources } from "./fetch";
import { fixtureDumps } from "./fixtures";
import { normalizeAndDedupe } from "./normalize";
import { generateWeeklyPdf } from "./pdf";
import {
  buildReport,
  renderWeeklyMarkdown,
  reportJson,
} from "./report";
import { SOURCES, type SourceConfig } from "./sources";
import {
  translateEvents,
  type TranslationCache,
  type TranslationProvider,
} from "./translate";
import type { RawSourceDump, WeeklyReport } from "./types";

export interface GenerateWeeklyReportOptions {
  mode: "fixture" | "live";
  now?: string;
  sources?: SourceConfig[];
  dumpsOverride?: RawSourceDump[];
  securityRelevanceThreshold?: string;
  translationProvider?: TranslationProvider;
  translationCache?: TranslationCache;
  translationConfigurationError?: boolean;
  fontBytes?: Uint8Array | ArrayBuffer | null;
}

export interface GeneratedWeeklyReport {
  report: WeeklyReport;
  dumps: RawSourceDump[];
  eventsJson: string;
  weeklyMd: string;
  pdfBytes: Uint8Array;
  translation: {
    translated: number;
    untranslated: number;
    failed: number;
    cacheErrors: number;
  };
}

export async function generateWeeklyReport(
  options: GenerateWeeklyReportOptions,
): Promise<GeneratedWeeklyReport> {
  const now = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(now.getTime())) {
    throw new Error("now must be a valid date");
  }
  const sources = options.sources ?? SOURCES;
  const dumps =
    options.dumpsOverride ??
    (options.mode === "fixture"
      ? fixtureDumps(now)
      : await fetchAllSources(sources));

  const thresholdValue = options.securityRelevanceThreshold?.trim();
  const minimumSecurityMatches = thresholdValue ? Number(thresholdValue) : 1;
  if (!Number.isInteger(minimumSecurityMatches) || minimumSecurityMatches < 1) {
    throw new Error("SECURITY_RELEVANCE_THRESHOLD must be a positive integer");
  }
  const { events, stats } = normalizeAndDedupe(dumps, sources, {
    minimumSecurityMatches,
  });
  const translated = await translateEvents(events, {
    provider: options.translationProvider,
    cache: options.translationCache,
    configurationError: options.translationConfigurationError,
  });

  const report = buildReport(translated.events, now, options.mode, stats);
  const eventsJson = reportJson(report);
  const weeklyMd = renderWeeklyMarkdown(report, dumps);
  const pdfBytes = await generateWeeklyPdf(report, {
    fontBytes: options.fontBytes,
  });

  return {
    report,
    dumps,
    eventsJson,
    weeklyMd,
    pdfBytes,
    translation: translated.stats,
  };
}
