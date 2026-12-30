import git from "isomorphic-git";
import http from "isomorphic-git/http/web";
import { MemoryFS } from "./memory-fs";
import type { ArtifactsNamespace } from "./types";

/**
 * Artifacts 周报仓库：创建/更新 + 提交文件。
 *
 * 依据官方文档：Artifacts binding 本身不能读写仓库内的文件，
 * 因此用 isomorphic-git + 内存文件系统构造提交，再通过仓库
 * remote + 短期 repo token 推送。
 */

export interface RepoFile {
  path: string; // 仓库相对路径，如 "reports/weekly.md"
  content: string | Uint8Array;
}

export interface PublishResult {
  repoName: string;
  remote: string;
  created: boolean;
  commitOid: string;
  pushedRefs: Record<string, unknown> | undefined;
  files: string[];
}

function tokenSecret(token: string): string {
  // token 形如 art_v2_<route>_<secret>?expires=<unix>
  return token.split("?expires=")[0]!;
}

/** 每周一个仓库：security-weekly-YYYY-Www */
export function weeklyRepoName(weekId: string): string {
  return `security-weekly-${weekId.toLowerCase()}`;
}

async function repoExists(artifacts: ArtifactsNamespace, name: string): Promise<boolean> {
  try {
    using repo = await artifacts.get(name);
    await repo.info();
    return true;
  } catch {
    return false;
  }
}

/**
 * 创建（或复用）周报仓库并提交一批文件。
 * 每个 ISO 周一个仓库；同周重复运行会追加提交。
 */
async function stage<T>(name: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
    throw new Error(`[${name}] ${msg}`);
  }
}

export async function publishWeeklyRepo(
  artifacts: ArtifactsNamespace,
  repoName: string,
  files: RepoFile[],
  commitMessage: string,
): Promise<PublishResult> {
  let created = false;
  let remote: string;
  let writeToken: string;

  if (await stage("exists", () => repoExists(artifacts, repoName))) {
    const got = await stage("get+token", async () => {
      using repo = await artifacts.get(repoName);
      const info = await repo.info();
      if (!info.remote) throw new Error(`repo ${repoName} has no remote in info()`);
      const token = await repo.createToken("write", 600); // 10 分钟短期写 token
      return { remote: info.remote, token: tokenSecret(token.plaintext) };
    });
    remote = got.remote;
    writeToken = got.token;
  } else {
    const result = await stage("create", () =>
      artifacts.create(repoName, {
        description: `Weekly cybersecurity digest ${repoName} (auto-generated)`,
        readOnly: false,
        setDefaultBranch: "main",
      }),
    );
    created = true;
    remote = result.remote;
    writeToken = tokenSecret(result.token);
  }

  // 内存 Git 仓库：仓库已存在且非空时先浅克隆 main，在其历史上追加提交；
  // 否则（新仓库/空仓库）直接 init。
  const dir = "/workspace";
  const fs = new MemoryFS();
  let needInit = true;
  if (!created) {
    try {
      await stage("git.clone", () =>
        git.clone({
          fs,
          http,
          dir,
          url: remote,
          ref: "main",
          singleBranch: true,
          depth: 1,
          onAuth: () => ({ username: "x", password: writeToken }),
        }),
      );
      needInit = false;
    } catch {
      // 空仓库或克隆失败：退回 init + 全新历史（首次推送）
      needInit = true;
    }
  }
  if (needInit) {
    await stage("git.init", () => git.init({ fs, dir, defaultBranch: "main" }));
  }

  await stage("write+add", async () => {
    for (const f of files) {
      const data = typeof f.content === "string" ? f.content : f.content;
      await fs.promises.writeFile(`${dir}/${f.path}`, data);
      await git.add({ fs, dir, filepath: f.path });
    }
  });

  const commitOid = await stage("git.commit", () =>
    git.commit({
      fs,
      dir,
      message: commitMessage,
      author: {
        name: "security-weekly-bot",
        email: "security-weekly-bot@users.noreply.invalid",
      },
    }),
  );

  const push = await stage("git.push", () =>
    git.push({
      fs,
      http,
      dir,
      url: remote,
      ref: "main",
      onAuth: () => ({ username: "x", password: writeToken }),
    }),
  );

  return {
    repoName,
    remote,
    created,
    commitOid,
    pushedRefs: push.refs,
    files: files.map((f) => f.path),
  };
}
