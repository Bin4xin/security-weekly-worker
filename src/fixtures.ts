/**
 * 本地 fixture 样本数据：不依赖外网即可跑通整个流水线。
 * 结构与真实抓取结果 RawSourceDump 一致。
 */
import type { RawSourceDump } from "./types";

export function fixtureDumps(now: Date): RawSourceDump[] {
  const iso = (daysAgo: number, hour = 9) => {
    const d = new Date(now.getTime() - daysAgo * 86400000);
    d.setUTCHours(hour, 0, 0, 0);
    return d.toISOString();
  };

  return [
    {
      sourceId: "cnvd",
      sourceName: "CNVD 国家信息安全漏洞共享平台（fixture 样本）",
      sourceUrl: "https://www.cnvd.org.cn/shareData/RssXml",
      fetchedAt: now.toISOString(),
      itemCount: 4,
      items: [
        {
          title: "关于Apache Log4j2远程代码执行漏洞（CVE-2021-44228）的更新通报",
          url: "https://fixture.invalid/cnvd/webinfo/1?utm_source=rss",
          summary: "CNVD发布关于Log4j2漏洞的补充通报，建议相关单位及时升级补丁。",
          publishedAt: iso(1),
          categories: ["漏洞通报"],
        },
        {
          title: "某国产OA系统存在任意文件上传漏洞",
          url: "https://fixture.invalid/cnvd/webinfo/2",
          summary: "某国产OA系统被披露存在任意文件上传漏洞，攻击者可实现远程代码执行。",
          publishedAt: iso(2),
          categories: ["漏洞通报"],
        },
        {
          title: "工信部就《网络安全事件报告管理办法》公开征求意见",
          url: "https://fixture.invalid/cnvd/webinfo/3",
          summary: "办法明确了网络安全事件的报告流程、时限与分级要求。",
          publishedAt: iso(3),
          categories: ["政策法规"],
        },
        {
          title: "多家单位遭勒索软件攻击，数据被加密",
          url: "https://fixture.invalid/cnvd/webinfo/4",
          summary: "监测到针对国内企业的勒索软件攻击事件，攻击者加密数据并索要赎金。",
          publishedAt: iso(4),
          categories: ["安全事件"],
        },
      ],
    },
    {
      sourceId: "cisa-alerts",
      sourceName: "CISA Alerts (US)（fixture 样本）",
      sourceUrl: "https://www.cisa.gov/cybersecurity-advisories/all.xml",
      fetchedAt: now.toISOString(),
      itemCount: 3,
      items: [
        {
          title: "CISA Adds CVE-2026-11111 to Known Exploited Vulnerabilities Catalog",
          url: "https://fixture.invalid/cisa/alerts/a",
          summary:
            "CISA has added one new vulnerability to its Known Exploited Vulnerabilities Catalog based on evidence of active exploitation.",
          publishedAt: iso(1, 14),
          categories: ["Alert"],
        },
        {
          title: "CISA Releases Advisory on Industrial Control Systems Vulnerability",
          url: "https://fixture.invalid/cisa/alerts/b",
          summary:
            "CISA released an advisory detailing a flaw in ICS software that could allow remote code execution.",
          publishedAt: iso(2, 15),
          categories: ["Alert"],
        },
        {
          title: "New Executive Order on Critical Infrastructure Cybersecurity Policy",
          url: "https://fixture.invalid/cisa/alerts/c",
          summary:
            "The executive order updates national policy on critical infrastructure cybersecurity and compliance reporting.",
          publishedAt: iso(3, 16),
          categories: ["Policy"],
        },
      ],
    },
    {
      sourceId: "bleepingcomputer",
      sourceName: "BleepingComputer（fixture 样本）",
      sourceUrl: "https://www.bleepingcomputer.com/feed/",
      fetchedAt: now.toISOString(),
      itemCount: 3,
      items: [
        {
          // 与 CISA 条目同 CVE：验证 CVE 级去重
          title: "CISA orders agencies to patch CVE-2026-11111 amid active exploitation",
          url: "https://fixture.invalid/bc/cve-2026-11111/",
          summary:
            "CISA has ordered federal agencies to remediate CVE-2026-11111 within three weeks due to active exploitation.",
          publishedAt: iso(1, 18),
          categories: ["Vulnerabilities"],
        },
        {
          // 与 CNVD 条目 URL 相同（带 utm 参数）：验证 URL 归一化去重
          title: "关于Apache Log4j2远程代码执行漏洞（CVE-2021-44228）的更新通报",
          url: "https://fixture.invalid/cnvd/webinfo/1?utm_source=feed&ref=feed",
          summary: "转载：CNVD发布关于Log4j2漏洞的补充通报。",
          publishedAt: iso(1, 10),
          categories: ["News"],
        },
        {
          title: "Ransomware gang claims breach of European logistics giant",
          url: "https://fixture.invalid/bc/logistics-breach/",
          summary:
            "A ransomware group claims it stole sensitive data from a European logistics company in a major breach.",
          publishedAt: iso(2, 20),
          categories: ["Incidents"],
        },
      ],
    },
  ];
}
