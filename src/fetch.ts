import { XMLParser } from "fast-xml-parser";
import type { SourceConfig } from "./sources";
import { SUMMARY_LIMITS, truncateSummary } from "./text";
import type { RawItem, RawSourceDump } from "./types";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MIN_INTERVAL_MS = 1_500; // 全局限速：相邻两次请求的最小间隔
const USER_AGENT =
  "security-weekly-digest/0.1 (+https://example.invalid; aggregated headlines only; rate-limited)";

export interface FetchOptions {
  timeoutMs?: number;
  minIntervalMs?: number;
  /** 每源条目上限（覆盖源配置） */
  maxItemsPerSource?: number;
  /** 自定义 fetch（测试注入用） */
  fetchImpl?: typeof fetch;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripHtml(input: string): string {
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  trimValues: true,
});

function textOf(node: unknown): string {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if ("#text" in obj) return textOf(obj["#text"]);
  }
  return "";
}

function linkOf(node: unknown): string {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    // Atom: 可能有多个 <link rel=...>，优先 alternate
    const alt = node.find(
      (l) =>
        typeof l === "object" &&
        l !== null &&
        (l as Record<string, unknown>)["@_rel"] === "alternate",
    );
    return linkOf(alt ?? node[0]);
  }
  if (typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if ("@_href" in obj) return String(obj["@_href"]);
    if ("#text" in obj) return String(obj["#text"]);
  }
  return "";
}

/** 解析 RSS 2.0 / RDF / Atom，返回归一化前的原始条目 */
export function parseFeed(xml: string, maxItems: number): RawItem[] {
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch {
    return [];
  }

  // RSS 2.0: rss > channel > item
  const rss = doc.rss as Record<string, unknown> | undefined;
  const rdf = doc["rdf:RDF"] as Record<string, unknown> | undefined;
  const feed = doc.feed as Record<string, unknown> | undefined;

  let entries: unknown[] = [];
  let kind: "rss" | "atom" = "rss";
  if (rss) {
    const channel = rss.channel as Record<string, unknown> | undefined;
    entries = asArray(channel?.item as unknown);
  } else if (rdf) {
    entries = asArray(rdf.item as unknown);
  } else if (feed) {
    kind = "atom";
    entries = asArray(feed.entry as unknown);
  } else {
    return [];
  }

  const items: RawItem[] = [];
  for (const entry of entries.slice(0, maxItems)) {
    const e = entry as Record<string, unknown>;
    const title = stripHtml(textOf(e.title));
    const url = kind === "atom" ? linkOf(e.link) : stripHtml(textOf(e.link));
    if (!title || !url) continue;

    const summaryRaw =
      textOf(e.description) || textOf(e.summary) || textOf(e.content);
    const dateRaw =
      textOf(e.pubDate) || textOf(e.published) || textOf(e.updated) || textOf(e["dc:date"]);
    let publishedAt: string | null = null;
    if (dateRaw) {
      const d = new Date(dateRaw);
      if (!Number.isNaN(d.getTime())) publishedAt = d.toISOString();
    }

    const categories = asArray(e.category as unknown)
      .map((c) => stripHtml(textOf(c)))
      .filter(Boolean);

    items.push({
      title,
      url,
      summary: summaryRaw
        ? truncateSummary(stripHtml(summaryRaw), SUMMARY_LIMITS.source)
        : undefined,
      publishedAt,
      categories,
    });
  }
  return items;
}

/** 解析 JSON Feed (https://jsonfeed.org) */
export function parseJsonFeed(json: string, maxItems: number): RawItem[] {
  let doc: { items?: unknown[] };
  try {
    doc = JSON.parse(json) as { items?: unknown[] };
  } catch {
    return [];
  }
  const items: RawItem[] = [];
  for (const entry of (doc.items ?? []).slice(0, maxItems)) {
    const e = entry as Record<string, unknown>;
    const title = stripHtml(String(e.title ?? ""));
    const url = String(e.url ?? e.external_url ?? "");
    if (!title || !url) continue;
    const dateRaw = String(e.date_published ?? e.date_modified ?? "");
    let publishedAt: string | null = null;
    if (dateRaw) {
      const d = new Date(dateRaw);
      if (!Number.isNaN(d.getTime())) publishedAt = d.toISOString();
    }
    items.push({
      title,
      url,
      summary: e.summary
        ? truncateSummary(stripHtml(String(e.summary)), SUMMARY_LIMITS.source)
        : undefined,
      publishedAt,
    });
  }
  return items;
}

/** 带超时与全局限速的抓取；单源失败不影响整体 */
export async function fetchSource(
  source: SourceConfig,
  opts: FetchOptions = {},
): Promise<RawSourceDump> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxItems = opts.maxItemsPerSource ?? source.maxItems ?? 30;
  const fetchedAt = new Date().toISOString();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let body: string;
    try {
      const res = await fetchImpl(source.url, {
        signal: controller.signal,
        headers: {
          "user-agent": USER_AGENT,
          accept:
            source.format === "json"
              ? "application/feed+json, application/json"
              : "application/rss+xml, application/atom+xml, application/xml, text/xml",
        },
        redirect: "follow",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = await res.text();
    } finally {
      clearTimeout(timer);
    }

    const items =
      source.format === "json"
        ? parseJsonFeed(body, maxItems)
        : parseFeed(body, maxItems);

    return {
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      fetchedAt,
      itemCount: items.length,
      items,
    };
  } catch (err) {
    return {
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      fetchedAt,
      itemCount: 0,
      items: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** 顺序抓取全部源，并在请求之间强制限速间隔 */
export async function fetchAllSources(
  sources: SourceConfig[],
  opts: FetchOptions = {},
): Promise<RawSourceDump[]> {
  const minInterval = opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const dumps: RawSourceDump[] = [];
  for (let i = 0; i < sources.length; i++) {
    if (i > 0) await sleep(minInterval); // 限速：串行 + 固定间隔
    dumps.push(await fetchSource(sources[i]!, opts));
  }
  return dumps;
}
