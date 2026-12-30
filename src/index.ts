import { runWeeklyPipeline } from "./pipeline";
import { FONT_R2_KEY } from "./pdf";
import type { Env } from "./types";

/**
 * 入口：
 * - scheduled：每周 Cron 触发（配置存在，但本 MVP 不部署、不启用真实定时）。
 * - fetch：本地/手动测试入口。
 *   GET  /                     使用说明
 *   POST /run                  手动触发一次周报生成（body 可空）
 *   GET  /reports/<path>       从 R2 读取 PDF（本地可验证的读取方式）
 *   POST /admin/upload-font    上传 CJK 字体到 R2（本地开发辅助）
 */

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

async function handleFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === "GET" && url.pathname === "/") {
    return json({
      service: "security-weekly-worker",
      usage: {
        run: 'POST /run  body: {"mode":"fixture"|"live","skipArtifacts":true,"now":"2026-12-30T00:00:00Z"}',
        pdf: "GET /reports/<weekId>.pdf  例: /reports/2026-W53.pdf",
        font: "POST /admin/upload-font  (raw ttf/otf body)",
        scheduled: "本地可用 curl 'http://localhost:<port>/__scheduled?cron=0+1+*+*+1' 触发 scheduled handler",
      },
      reportMode: env.REPORT_MODE ?? "fixture",
    });
  }

  if (request.method === "POST" && url.pathname === "/run") {
    const body = (await request.json().catch(() => ({}))) as {
      mode?: string;
      now?: string;
      skipArtifacts?: boolean;
    };
    const mode =
      body.mode === "live" || body.mode === "fixture"
        ? body.mode
        : env.REPORT_MODE === "live"
          ? "live"
          : "fixture";
    try {
      const result = await runWeeklyPipeline(env, {
        mode,
        now: body.now,
        skipArtifacts: body.skipArtifacts === true,
      });
      return json(result);
    } catch (err) {
      return json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
  }

  if (request.method === "GET" && url.pathname.startsWith("/reports/")) {
    const key = url.pathname.slice("/".length); // reports/xxx.pdf
    const obj = await env.REPORTS_BUCKET.get(key);
    if (!obj) return json({ error: "not found", key }, 404);
    return new Response(obj.body, {
      headers: {
        "content-type": obj.httpMetadata?.contentType ?? "application/pdf",
        "content-disposition": `inline; filename="${key.split("/").pop()}"`,
      },
    });
  }

  if (request.method === "POST" && url.pathname === "/admin/upload-font") {
    // 本地开发辅助：把 CJK 字体写入（本地模拟器）R2。生产环境请删除或加认证。
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength < 1024) {
      return json({ error: "font body too small" }, 400);
    }
    await env.REPORTS_BUCKET.put(FONT_R2_KEY, bytes, {
      httpMetadata: { contentType: "font/ttf" },
    });
    return json({ ok: true, key: FONT_R2_KEY, bytes: bytes.byteLength });
  }

  if (request.method === "POST" && url.pathname === "/admin/read-token") {
    // 本地开发辅助：为指定仓库签发短期只读 token，便于 git clone 验证。
    // 生产环境请删除或加认证。token 是仓库级凭证，用完即弃，勿写入日志/配置。
    const body = (await request.json().catch(() => ({}))) as { repo?: string };
    if (!body.repo) return json({ error: "missing repo" }, 400);
    try {
      using repo = await env.ARTIFACTS.get(body.repo);
      const info = await repo.info();
      const token = await repo.createToken("read", 3600);
      return json({ repo: body.repo, remote: info.remote, token: token.plaintext });
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : String(err) },
        404,
      );
    }
  }

  return json({ error: "not found" }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleFetch(request, env);
  },

  async scheduled(
    _controller: unknown,
    env: Env,
    _ctx: unknown,
  ): Promise<void> {
    const mode = env.REPORT_MODE === "live" ? "live" : "fixture";
    const result = await runWeeklyPipeline(env, { mode });
    console.log(
      `[weekly] ${result.weekId} events=${result.eventCount} pdf=${result.files.pdfPath} (${result.pdfSizeBytes}B) artifacts=${"repoName" in result.artifacts ? result.artifacts.repoName : JSON.stringify(result.artifacts)}`,
    );
  },
};
