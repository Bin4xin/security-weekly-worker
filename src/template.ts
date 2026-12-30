/**
 * Worker 运行时无法读取文件，因此模板内嵌为字符串常量。
 * 与仓库中的 templates/weekly.md 保持逐字节一致
 * （scripts/local-test.mjs 会断言二者相同）。
 */
export const DEFAULT_WEEKLY_TEMPLATE = `# 网络安全事件周报 {{weekId}}

- 生成时间：{{generatedAt}}（UTC）
- 报告周期：{{rangeFrom}} ~ {{rangeTo}}
- 数据模式：{{modeLabel}}
- 事件总数：{{totalEvents}}
- 按地区：国内 {{countDomestic}} / 国外 {{countForeign}}
- 按分类：漏洞 {{countVuln}} / 事件 {{countIncident}} / 政策 {{countPolicy}} / 其他 {{countOther}}
- 条目处理：原始 {{rawCount}} / 安全过滤 {{filteredCount}} / 重复合并 {{mergedCount}}

## 事件清单

{{#events}}- **[{{title}}]({{url}})**{{cveSuffix}}
  - 地区/分类：{{regionLabel}} / {{categoryLabel}} · 来源：{{source}} · 发布：{{publishedDate}}
{{#translationStatusPresent}}  - 翻译状态：{{translationStatus}}{{#originalTitlePresent}}；原文标题：{{originalTitle}}{{/originalTitlePresent}}
{{/translationStatusPresent}}
{{#summaryPresent}}  - 摘要：{{summary}}
{{/summaryPresent}}{{/events}}
## 数据源抓取情况

{{#sources}}- {{name}}：{{status}}（{{itemCount}} 条）
{{/sources}}
---

_版权声明：内容版权归各原站所有。_
`;
