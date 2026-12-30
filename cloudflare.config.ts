import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Namespace 可通过环境变量 ARTIFACTS_NAMESPACE 覆盖，默认 "default"。
// 本地开发（cf dev）默认使用 Artifacts 本地模拟器，不访问已部署仓库。
const ARTIFACTS_NAMESPACE = process.env.ARTIFACTS_NAMESPACE ?? "default";
// 绑定已存在的 R2 桶；部署前需先创建：cf r2 buckets create security-weekly-reports
const REPORTS_BUCKET_NAME =
  process.env.REPORTS_BUCKET_NAME ?? "security-weekly-reports";

export default defineConfig({
  worker: {
    name: "security-weekly-worker",
    entrypoint,
    // Set this to today's date
    compatibilityDate: "2026-12-30",
    env: {
      ARTIFACTS: bindings.artifacts({
        namespace: ARTIFACTS_NAMESPACE,
        // 本地开发默认走本地模拟器（等价于 dev: { remote: false }）。
        // 如需本地直连已部署 Artifacts，改为 dev: { remote: true } 并完成 cf 认证。
        dev: { remote: false },
      }),
      REPORTS_BUCKET: bindings.r2({
        name: REPORTS_BUCKET_NAME,
      }),
      REPORT_MODE: bindings.text("fixture"),
      TRANSLATION_API_URL: bindings.text(process.env.TRANSLATION_API_URL ?? ""),
      TRANSLATION_MODEL: bindings.text(process.env.TRANSLATION_MODEL ?? "gpt-4o-mini"),
      SECURITY_RELEVANCE_THRESHOLD: bindings.text(
        process.env.SECURITY_RELEVANCE_THRESHOLD ?? "1",
      ),
    },
    // 每周一 01:00 UTC 触发。仅作配置，本 MVP 不部署、不启用真实 Cron。
    triggers: [triggers.scheduled({ schedule: "0 1 * * 1" })],
  },
});
