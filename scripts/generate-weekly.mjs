#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { generateWeeklyReport } from "../src/generate.ts";
import { createHttpTranslationProvider } from "../src/translate.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseCliArgs(args) {
  return parseArgs({
    args,
    allowPositionals: false,
    strict: true,
    options: {
      mode: { type: "string" },
      now: { type: "string" },
      "output-dir": { type: "string", default: "out" },
      push: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  }).values;
}

function translationConfiguration(env) {
  if (!env.TRANSLATION_API_URL && !env.TRANSLATION_API_KEY) return {};
  if (!env.TRANSLATION_API_URL || !env.TRANSLATION_API_KEY) {
    return { translationConfigurationError: true };
  }
  try {
    return {
      translationProvider: createHttpTranslationProvider(
        env.TRANSLATION_API_URL,
        env.TRANSLATION_API_KEY,
        env.TRANSLATION_MODEL ?? "gpt-4o-mini",
      ),
    };
  } catch {
    return { translationConfigurationError: true };
  }
}

function writeOutputFile(outputDir, path, content) {
  const absolutePath = join(outputDir, path);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, content);
  return path;
}

function gitOutput(args, cwd = root) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function assertCronPublishAllowed(outputDir) {
  if (process.env.CNB_IS_CRONEVENT !== "true") {
    throw new Error("--push is only allowed from a CNB scheduled event");
  }
  if (!process.env.CNB_TOKEN?.trim()) {
    throw new Error("--push requires the temporary CNB_TOKEN");
  }
  const repoRoot = resolve(gitOutput(["rev-parse", "--show-toplevel"]));
  if (outputDir !== repoRoot) {
    throw new Error("--push requires --output-dir to be the repository root");
  }
  if (gitOutput(["diff", "--cached", "--name-only"])) {
    throw new Error("Refusing to publish because the index already has staged changes");
  }
  const origin = gitOutput(["remote", "get-url", "origin"]);
  const webHost = process.env.CNB_WEB_HOST;
  const repoSlug = process.env.CNB_REPO_SLUG?.replace(/^\/+|\/+$/g, "");
  if (!webHost || !repoSlug) {
    throw new Error("--push requires the CNB repository host and slug context");
  }
  let remoteUrl;
  let expectedUrl;
  try {
    remoteUrl = new URL(origin);
    expectedUrl = new URL(`https://${webHost}/${repoSlug}`);
  } catch {
    throw new Error("The origin remote or CNB repository context is invalid");
  }
  if (
    remoteUrl.protocol !== "https:" ||
    remoteUrl.username ||
    remoteUrl.password ||
    remoteUrl.search ||
    remoteUrl.hash ||
    remoteUrl.host !== expectedUrl.host ||
    remoteUrl.pathname.replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase() !==
      expectedUrl.pathname.replace(/\/+$/, "").toLowerCase()
  ) {
    throw new Error("The origin remote does not match this CNB repository");
  }
}

function publishReport(report, outputDir, outputFiles) {
  const stagePaths = [
    `reports/${report.weekId}.md`,
    `reports/${report.weekId}.pdf`,
    `data/events/${report.weekId}.json`,
    `data/raw/${report.weekId}`,
  ];
  execFileSync("git", ["add", "--", ...stagePaths], {
    cwd: outputDir,
    stdio: "inherit",
  });
  if (!gitOutput(["diff", "--cached", "--name-only"], outputDir)) {
    console.log("Report files are unchanged; no commit needed.");
    return false;
  }

  execFileSync(
    "git",
    [
      "-c",
      "user.name=security-weekly-bot",
      "-c",
      "user.email=security-weekly-bot@users.noreply.cnb.cool",
      "commit",
      "-m",
      `docs: publish weekly security report ${report.weekId}`,
    ],
    { cwd: outputDir, stdio: "inherit" },
  );

  const askPassDir = mkdtempSync(join(tmpdir(), "security-weekly-askpass-"));
  const askPassPath = join(askPassDir, "askpass.sh");
  const askPassScript = [
    "#!/bin/sh",
    'case "$1" in',
    '  *Username*) printf "%s\\n" "${CNB_TOKEN_USER_NAME:-cnb}" ;;',
    '  *Password*) printf "%s\\n" "$CNB_TOKEN" ;;',
    "  *) exit 1 ;;",
    "esac",
    "",
  ].join("\n");
  try {
    writeFileSync(askPassPath, askPassScript, { mode: 0o700 });
    chmodSync(askPassPath, 0o700);
    execFileSync(
      "git",
      [
        "-c",
        "credential.helper=",
        "push",
        "--porcelain",
        "origin",
        "HEAD:refs/heads/main",
      ],
      {
        cwd: outputDir,
        env: {
          ...process.env,
          GIT_ASKPASS: askPassPath,
          GIT_TERMINAL_PROMPT: "0",
        },
        stdio: "inherit",
      },
    );
  } finally {
    rmSync(askPassDir, { recursive: true, force: true });
  }
  console.log(`Published ${outputFiles.length} report files to main.`);
  return true;
}

export async function generateAndWrite(options) {
  if (options.push) assertCronPublishAllowed(options.outputDir);
  const fontPath = join(root, "assets/font.ttf");
  const fontBytes = readFileSync(fontPath);
  const generated = await generateWeeklyReport({
    mode: options.mode,
    now: options.now,
    securityRelevanceThreshold: process.env.SECURITY_RELEVANCE_THRESHOLD,
    ...translationConfiguration(process.env),
    fontBytes,
  });

  const outputFiles = [
    writeOutputFile(
      options.outputDir,
      `reports/${generated.report.weekId}.md`,
      generated.weeklyMd,
    ),
    writeOutputFile(
      options.outputDir,
      `reports/${generated.report.weekId}.pdf`,
      generated.pdfBytes,
    ),
    writeOutputFile(
      options.outputDir,
      `data/events/${generated.report.weekId}.json`,
      generated.eventsJson,
    ),
  ];
  for (const dump of generated.dumps) {
    outputFiles.push(
      writeOutputFile(
        options.outputDir,
        `data/raw/${generated.report.weekId}/${dump.sourceId}.json`,
        JSON.stringify(dump, null, 2),
      ),
    );
  }

  if (options.push) {
    publishReport(generated.report, options.outputDir, outputFiles);
  }

  console.log(
    [
      `Generated ${generated.report.weekId} (${generated.report.totalEvents} events, ${generated.report.mode})`,
      `Sources: ${generated.dumps.map((dump) => `${dump.sourceId}=${dump.error ? "error" : dump.itemCount}`).join(", ")}`,
      `Translation: ${generated.translation.translated} translated, ${generated.translation.untranslated} untranslated, ${generated.translation.failed} failed`,
      `PDF: ${generated.pdfBytes.byteLength} bytes`,
      `Output: ${relative(root, options.outputDir) || "."}`,
    ].join("\n"),
  );
  return { ...generated, outputFiles };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: npm run report:live -- [--now ISO_DATE] [--output-dir DIR] [--push]\n" +
        "       npm run report:fixture -- [--now ISO_DATE] [--output-dir DIR]",
    );
    return;
  }
  if (args.mode !== "live" && args.mode !== "fixture") {
    throw new Error("Specify --mode live or --mode fixture");
  }
  const outputDir = resolve(root, args["output-dir"]);
  if (args.push && args.mode !== "live") {
    throw new Error("--push cannot be used with fixture mode");
  }
  await generateAndWrite({
    mode: args.mode,
    now: args.now,
    outputDir,
    push: args.push,
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(
      "Weekly report generation failed:",
      error instanceof Error ? error.message : String(error),
    );
    process.exitCode = 1;
  });
}
