import type { Category, Region } from "./types";

/** 可配置的订阅源。新增源只需在此数组追加一项。 */
export interface SourceConfig {
  id: string;
  name: string;
  /** RSS / Atom / JSON Feed 地址（公开、免登录） */
  url: string;
  /** 传输格式，默认 rss（RSS/Atom 自动嗅探） */
  format?: "rss" | "json";
  region: Region;
  /** 该源的默认分类；条目级分类规则仍可覆盖 */
  defaultCategory: Category;
  /** trusted 源豁免相关性判定；其余源默认需匹配安全关键词 */
  securityRelevance?: "trusted" | "filter";
  tags?: string[];
  /** 每源最多取多少条，防失控 */
  maxItems?: number;
  /** 源站响应较慢时覆盖默认抓取超时 */
  timeoutMs?: number;
}

/**
 * 示例源（全部为公开、免登录、允许聚合摘要的安全资讯源）。
 * 抓取时只取标题 / 链接 / 摘要，全文版权归原站所有，报告中仅保留摘要与链接。
 */
export const SOURCES: SourceConfig[] = [
  {
    id: "cisa-alerts",
    name: "CISA Alerts (US)",
    url: "https://www.cisa.gov/cybersecurity-advisories/all.xml",
    format: "rss",
    region: "foreign",
    defaultCategory: "incident",
    securityRelevance: "trusted",
    tags: ["advisory", "us-cert"],
    maxItems: 30,
    timeoutMs: 30_000,
  },
  {
    id: "bleepingcomputer",
    name: "BleepingComputer",
    url: "https://www.bleepingcomputer.com/feed/",
    format: "rss",
    region: "foreign",
    defaultCategory: "incident",
    securityRelevance: "trusted",
    tags: ["news"],
    maxItems: 30,
  },
  {
    id: "thehackernews",
    name: "The Hacker News",
    url: "https://feeds.feedburner.com/TheHackersNews",
    format: "rss",
    region: "foreign",
    defaultCategory: "incident",
    securityRelevance: "trusted",
    tags: ["news"],
    maxItems: 30,
    timeoutMs: 30_000,
  },
  {
    id: "cnvd",
    name: "CNVD 国家信息安全漏洞共享平台",
    url: "https://www.cnvd.org.cn/shareData/RssXml",
    format: "rss",
    region: "domestic",
    defaultCategory: "vuln",
    securityRelevance: "trusted",
    tags: ["vuln", "cn"],
    maxItems: 30,
  },
  {
    id: "freebuf",
    name: "Freebuf",
    url: "https://www.freebuf.com/feed",
    format: "rss",
    region: "domestic",
    defaultCategory: "incident",
    securityRelevance: "trusted",
    tags: ["news", "cn"],
    maxItems: 30,
  },
  // 以下三个源在数据中心 IP 下通常也可达（2026-12 实测），适合作为 live 验证源
  {
    id: "solidot",
    name: "Solidot 奇客（科技资讯，含安全报道）",
    url: "https://www.solidot.org/index.rss",
    format: "rss",
    region: "domestic",
    defaultCategory: "other",
    securityRelevance: "filter",
    tags: ["news", "cn"],
    maxItems: 20,
  },
  {
    id: "krebsonsecurity",
    name: "Krebs on Security",
    url: "https://krebsonsecurity.com/feed/",
    format: "rss",
    region: "foreign",
    defaultCategory: "incident",
    securityRelevance: "trusted",
    tags: ["news"],
    maxItems: 20,
  },
  {
    id: "schneier",
    name: "Schneier on Security",
    url: "https://www.schneier.com/feed/atom/",
    format: "rss",
    region: "foreign",
    defaultCategory: "policy",
    securityRelevance: "trusted",
    tags: ["opinion", "policy"],
    maxItems: 20,
  },
];
