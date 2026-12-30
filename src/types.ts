/** 统一事件结构（归一化后的输出单元） */

export type Region = "domestic" | "foreign"; // 国内 / 国外
export type Category = "vuln" | "incident" | "policy" | "other"; // 漏洞 / 事件 / 政策 / 其他

export interface SecurityEvent {
  /** 稳定 ID：canonical URL / 标题哈希 / CVE 派生 */
  id: string;
  title: string;
  /** 源名称（人类可读） */
  source: string;
  /** 源 ID（机器可读） */
  sourceId: string;
  url: string;
  /** ISO 8601，无法解析时为 null */
  publishedAt: string | null;
  category: Category;
  region: Region;
  summary: string;
  translationStatus?: "translated" | "untranslated" | "failed";
  originalTitle?: string;
  originalSummary?: string;
  cveIds: string[];
  tags: string[];
  /** 去重归并时保留的其他来源 URL */
  duplicateOf?: string[];
}

export interface EventProcessingStats {
  rawCount: number;
  afterDedupe: number;
  filteredByRelevance: number;
  mergedByUrl: number;
  mergedByTitle: number;
  mergedByCve: number;
}

export interface RawItem {
  title: string;
  url: string;
  summary?: string;
  publishedAt?: string | null;
  categories?: string[];
  cveIds?: string[];
}

export interface RawSourceDump {
  sourceId: string;
  sourceName: string;
  sourceUrl: string;
  fetchedAt: string;
  itemCount: number;
  items: RawItem[];
  error?: string;
}

export interface WeeklyReport {
  weekId: string; // YYYY-Www, ISO week (UTC)
  generatedAt: string;
  range: { from: string; to: string };
  mode: "fixture" | "live";
  totalEvents: number;
  counts: {
    byRegion: Record<Region, number>;
    byCategory: Record<Category, number>;
  };
  processing: EventProcessingStats;
  events: SecurityEvent[];
}

/** 最小 Artifacts 绑定类型（正式类型由 `cf workers types` 生成到 .cloudflare/types） */
export interface ArtifactsCreateRepoResult {
  name: string;
  remote: string;
  defaultBranch: string;
  token: string;
}

export interface ArtifactsCreateTokenResult {
  plaintext: string;
  expiresAt?: string;
}

export interface ArtifactsRepoHandle extends Disposable {
  info(): Promise<{ name: string; remote?: string; defaultBranch?: string }>;
  createToken(
    scope?: "read" | "write",
    ttl?: number,
  ): Promise<ArtifactsCreateTokenResult>;
}

export interface ArtifactsNamespace {
  create(
    name: string,
    opts?: { readOnly?: boolean; description?: string; setDefaultBranch?: string },
  ): Promise<ArtifactsCreateRepoResult>;
  get(name: string): Promise<ArtifactsRepoHandle>;
  list(opts?: { limit?: number; cursor?: string }): Promise<{
    repos: Array<{ name: string; status: string }>;
    cursor?: string | null;
  }>;
}

export interface Env {
  ARTIFACTS: ArtifactsNamespace;
  REPORTS_BUCKET: R2Bucket;
  REPORT_MODE?: string;
  ARTIFACTS_NAMESPACE?: string;
  TRANSLATION_API_URL?: string;
  TRANSLATION_API_KEY?: string;
  TRANSLATION_MODEL?: string;
  SECURITY_RELEVANCE_THRESHOLD?: string;
}
