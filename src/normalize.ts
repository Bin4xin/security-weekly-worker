import type { SourceConfig } from "./sources";
import { SUMMARY_LIMITS, truncateSummary } from "./text";
import type {
  Category,
  EventProcessingStats,
  RawSourceDump,
  Region,
  SecurityEvent,
} from "./types";

// ---------- 工具 ----------

/** FNV-1a 64-bit（用两个 32 位拼接）— 足够做去重哈希，无外部依赖 */
export function fnv1a(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + 0x9e3779b9;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

/** URL 归一化：去跟踪参数、去锚点、去末尾斜线、host 小写 */
export function canonicalUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();
    const drop = [...u.searchParams.keys()].filter((k) =>
      /^(utm_|spm|from|ref|source|share)/i.test(k),
    );
    drop.forEach((k) => u.searchParams.delete(k));
    let s = u.toString();
    if (s.endsWith("/") && u.pathname !== "/") s = s.slice(0, -1);
    return s;
  } catch {
    return raw.trim();
  }
}

/** 标题归一化（用于哈希去重）：小写、去标点空白 */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

export function extractCveIds(text: string): string[] {
  const matches = text.match(/CVE-\d{4}-\d{4,7}/gi) ?? [];
  return [...new Set(matches.map((m) => m.toUpperCase()))];
}

// ---------- 分类规则 ----------

const VULN_RE =
  /(CVE-\d{4}-\d{4,7}|漏洞|0day|0-day|零日|RCE|远程代码执行|提权|权限提升|injection|注入|XSS|溢出|overflow|patch tuesday|补丁|安全更新|security update|vulnerability|flaw)/i;
const POLICY_RE =
  /(政策|法规|监管|合规|法案|条例|征求意见|国家标准|标准发布|GB\/T|等保|网信办|工信部|公安部|通告|通报|policy|regulation|compliance|executive order|directive|NIS2|DORA|GDPR|监管总局)/i;
const INCIDENT_RE =
  /(攻击|入侵|泄露|泄漏|勒索|ransomware|breach|leak|hack|apt|钓鱼|phishing|恶意|malware|僵尸网络|botnet|ddos|瘫痪|中断|窃取|espionage|数据泄露|数据泄漏|incident|attack)/i;

export function classifyCategory(
  title: string,
  summary: string,
  sourceDefault: Category,
): Category {
  const text = `${title} ${summary}`;
  // 含 CVE 编号的条目优先判为漏洞（"漏洞通报"不应被政策规则抢走）
  if (/CVE-\d{4}-\d{4,7}/i.test(text)) return "vuln";
  if (POLICY_RE.test(text)) return "policy";
  if (VULN_RE.test(text)) return "vuln";
  if (INCIDENT_RE.test(text)) return "incident";
  return sourceDefault;
}

const DOMESTIC_RE = /([\u4e00-\u9fff]|cnvd|cnnvd|奇安信|绿盟|安天|微步|阿里云|腾讯云|华为)/;

export const DEFAULT_SECURITY_KEYWORDS: RegExp[] = [
  /CVE-\d{4}-\d{4,7}/i,
  /漏洞|零日|远程代码执行|提权|注入|安全更新|补丁|被盗|窃取|代码泄露/i,
  /网络安全|网络攻击|数据泄露|勒索|钓鱼|恶意软件|入侵|漏洞利用|隐私/i,
  /\b(?:cybersecurity|cyber attack|attack|vulnerabilit(?:y|ies)|exploit|ransomware|phishing|malware|data breach|data leak|security advisory|security update|patch|intrusion|hack(?:ed|ing)?|stolen|steal|theft|exfiltration|apt)\b/i,
  /\b(?:CISA|NIST|CERT|KEV|IOC|DDoS|XSS|SQLi|RCE)\b/i,
];

export interface NormalizeOptions {
  securityKeywords?: readonly RegExp[];
  minimumSecurityMatches?: number;
}

function meetsSecurityThreshold(
  title: string,
  summary: string,
  categories: string[] | undefined,
  keywords: readonly RegExp[],
  threshold: number,
): boolean {
  const text = `${title} ${summary} ${(categories ?? []).join(" ")}`;
  let matches = 0;
  for (const keyword of keywords) {
    keyword.lastIndex = 0;
    if (keyword.test(text) && ++matches >= threshold) return true;
  }
  return false;
}

export function classifyRegion(
  title: string,
  summary: string,
  sourceDefault: Region,
): Region {
  // 源配置的 region 优先；仅在源未声明时按内容猜测
  if (sourceDefault) return sourceDefault;
  return DOMESTIC_RE.test(`${title} ${summary}`) ? "domestic" : "foreign";
}

// ---------- 归一化 + 去重 ----------

export interface NormalizeResult {
  events: SecurityEvent[];
  stats: EventProcessingStats;
}

export function normalizeAndDedupe(
  dumps: RawSourceDump[],
  sources: SourceConfig[],
  options: NormalizeOptions = {},
): NormalizeResult {
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const stats: EventProcessingStats = {
    rawCount: 0,
    afterDedupe: 0,
    filteredByRelevance: 0,
    mergedByUrl: 0,
    mergedByTitle: 0,
    mergedByCve: 0,
  };
  const keywords = options.securityKeywords ?? DEFAULT_SECURITY_KEYWORDS;
  const threshold = Math.max(1, Math.floor(options.minimumSecurityMatches ?? 1));

  const byUrl = new Map<string, SecurityEvent>();
  const byTitle = new Map<string, SecurityEvent>();
  const byCve = new Map<string, SecurityEvent>();
  const events: SecurityEvent[] = [];

  for (const dump of dumps) {
    const src = sourceById.get(dump.sourceId);
    if (!src) continue;
    for (const item of dump.items) {
      stats.rawCount++;
      if (
        src.securityRelevance !== "trusted" &&
        !meetsSecurityThreshold(
          item.title,
          item.summary ?? "",
          item.categories,
          keywords,
          threshold,
        )
      ) {
        stats.filteredByRelevance++;
        continue;
      }
      const url = canonicalUrl(item.url);
      const titleKey = fnv1a(normalizeTitle(item.title));
      const cveIds = extractCveIds(`${item.title} ${item.summary ?? ""}`);

      // 三级去重：canonical URL -> 标题哈希 -> CVE ID
      const existingByUrl = byUrl.get(url);
      const existingByTitle = byTitle.get(titleKey);
      const existingByCve = cveIds.map((c) => byCve.get(c)).find(Boolean);
      const existing = existingByUrl ?? existingByTitle ?? existingByCve;

      if (existing) {
        if (existingByUrl) stats.mergedByUrl++;
        else if (existingByTitle) stats.mergedByTitle++;
        else stats.mergedByCve++;
        existing.duplicateOf = [...new Set([...(existing.duplicateOf ?? []), url])];
        existing.cveIds = [...new Set([...existing.cveIds, ...cveIds])];
        existing.tags = [...new Set([...existing.tags, ...(src.tags ?? [])])];
        if (!existing.summary && item.summary) existing.summary = item.summary;
        continue;
      }

      const summary = item.summary ?? "";
      const category = classifyCategory(item.title, summary, src.defaultCategory);
      const region = classifyRegion(item.title, summary, src.region);

      const event: SecurityEvent = {
        id: cveIds[0] ? `cve:${cveIds[0].toLowerCase()}` : `url:${fnv1a(url)}`,
        title: item.title.trim(),
        source: dump.sourceName,
        sourceId: dump.sourceId,
        url,
        publishedAt: item.publishedAt ?? null,
        category,
        region,
        summary: truncateSummary(summary, SUMMARY_LIMITS.source),
        cveIds,
        tags: [...new Set([...(src.tags ?? []), ...(item.categories ?? []).slice(0, 3)])],
      };
      events.push(event);
      byUrl.set(url, event);
      byTitle.set(titleKey, event);
      for (const c of cveIds) byCve.set(c, event);
    }
  }

  events.sort((a, b) => {
    const ta = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const tb = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return tb - ta;
  });
  stats.afterDedupe = events.length;
  return { events, stats };
}
