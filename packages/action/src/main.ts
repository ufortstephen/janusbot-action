import { formatReport, scanRepo } from "@janusbot/scanner";
import { appendFile, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { upsertComment } from "./comment.ts";
import { annotations, fails, markdownReport, parseCategories, parseFailOn, worst } from "./format.ts";
import { categoryOf } from "@janusbot/scanner";

/*
 * Entry point for action.yml. Inputs arrive as JANUS_* variables the composite step sets; everything else is the
 * environment GitHub gives every step. Exits 1 when a finding reaches `fail-on`, 2 on a bad input.
 */

const env = (name: string) => process.env[name]?.trim() ?? "";

const workspace = env("GITHUB_WORKSPACE") || process.cwd();
const root = resolve(workspace, env("JANUS_PATH") || ".");
const failOn = parseFailOn(env("JANUS_FAIL_ON"));
if (!failOn) {
  console.log(`::error::Unknown fail-on "${env("JANUS_FAIL_ON")}". Use none, broken, critical, high, medium or low.`);
  process.exit(2);
}

const categories = parseCategories(env("JANUS_CATEGORIES"));
if (!categories) {
  console.log(`::error::Unknown categories "${env("JANUS_CATEGORIES")}". Use any of api, sdk_major, security, deprecation, framework.`);
  process.exit(2);
}

const scanned = await scanRepo(root, { registry: env("JANUS_REGISTRY") !== "false", advisories: env("JANUS_ADVISORIES") !== "false" });
const result = { ...scanned, findings: scanned.findings.filter((f) => categories.has(categoryOf(f.record))) };
const { findings } = result;
/** Usages are relative to the scanned directory; annotations and links need the repo root. */
const path = (file: string) => relative(workspace, join(root, file)).split("\\").join("/");

console.log(formatReport(result, { color: true }));
for (const line of annotations(findings, path)) console.log(line);

const event = await readEvent();
const sha = event?.pull_request?.head?.sha ?? env("GITHUB_SHA");
const server = env("GITHUB_SERVER_URL") || "https://github.com";
const repo = env("GITHUB_REPOSITORY");
const report = markdownReport(findings, { path, blob: repo && sha ? `${server}/${repo}/blob/${sha}/` : undefined });

if (env("GITHUB_STEP_SUMMARY")) await appendFile(env("GITHUB_STEP_SUMMARY"), `${report}\n`);
if (env("GITHUB_OUTPUT")) await appendFile(env("GITHUB_OUTPUT"), `findings=${findings.length}\nworst=${worst(findings) ?? ""}\n`);

const pr = event?.pull_request?.number;
if (pr && env("JANUS_COMMENT") !== "false") {
  const token = env("JANUS_TOKEN");
  const posted = token
    ? await upsertComment({ repo, pr, token, api: env("GITHUB_API_URL") || undefined }, report, findings.length === 0)
    : { error: "no token" };
  if ("error" in posted) {
    console.log(`::warning::Couldn't comment on the PR (${posted.error}). Give the job \`pull-requests: write\`, or set comment: false.`);
  } else if (posted.posted !== "skipped") {
    console.log(`PR comment ${posted.posted}.`);
  }
}

if (fails(findings, failOn)) {
  console.log(`::error::Janusbot found changes at or above "${failOn}" severity.`);
  process.exit(1);
}

/** The webhook payload that started the run. Only pull_request and pull_request_target events carry a PR. */
async function readEvent(): Promise<{ pull_request?: { number?: number; head?: { sha?: string } } } | undefined> {
  if (!env("GITHUB_EVENT_PATH")) return undefined;
  try {
    return JSON.parse(await readFile(env("GITHUB_EVENT_PATH"), "utf8"));
  } catch {
    return undefined;
  }
}
