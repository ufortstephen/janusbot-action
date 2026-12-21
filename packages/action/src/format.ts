import { CATEGORIES, CATEGORY_LABEL, categoryOf, providerLabel, SEVERITY_ORDER, type ChangeCategory, type Finding, type Severity, type Usage } from "@janusbot/scanner";

/** Where the comment's links point. The app opens the tested fix PRs this Action can only point at. */
export const SITE_URL = "https://janusbot.io";
export const APP_SLUG = "janusbot";
export const installUrl = () => `https://github.com/apps/${APP_SLUG}/installations/new`;

/** Hidden line that marks the PR comment as ours, so each run edits it instead of adding another. */
export const MARKER = "<!-- janusbot-scan -->";

/** Annotations per run. GitHub shows at most 10 of each level per step and 50 per job, so more only fill the log. */
const MAX_ANNOTATIONS = 50;

/** "none" never fails the job; a severity fails it on a finding at least that severe. */
export type FailOn = Severity | "none";

export function parseFailOn(value: string): FailOn | undefined {
  const v = value.trim().toLowerCase() || "critical";
  return v === "none" || SEVERITY_ORDER.includes(v as Severity) ? (v as FailOn) : undefined;
}

export function fails(findings: readonly Finding[], failOn: FailOn): boolean {
  if (failOn === "none") return false;
  const threshold = SEVERITY_ORDER.indexOf(failOn);
  return findings.some((f) => SEVERITY_ORDER.indexOf(f.severity) <= threshold);
}

/**
 * The categories the `categories` input keeps: all of them when it's empty, else the comma-separated list.
 * Undefined when it names one that doesn't exist.
 */
export function parseCategories(value: string): Set<ChangeCategory> | undefined {
  const asked = value.split(",").map((c) => c.trim().toLowerCase().replace(/-/g, "_")).filter(Boolean);
  if (asked.length === 0) return new Set(CATEGORIES);
  return asked.every((c) => (CATEGORIES as string[]).includes(c)) ? new Set(asked as ChangeCategory[]) : undefined;
}

/** The most severe finding's severity, or undefined when there are none. */
export const worst = (findings: readonly Finding[]): Severity | undefined =>
  SEVERITY_ORDER.find((s) => findings.some((f) => f.severity === s));

const LEVEL: Record<Severity, "error" | "warning" | "notice"> = {
  broken: "error",
  critical: "error",
  high: "warning",
  medium: "notice",
  low: "notice",
};

/** Workflow commands end at a newline and split on `%`; properties also split on `:` and `,`. */
const escapeData = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escapeProperty = (s: string) => escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

/** Record text marks code with backticks, which annotations show literally. */
const plain = (s: string) => s.replace(/`([^`]+)`/g, "$1");

/**
 * One `::error`/`::warning`/`::notice` line per place a finding touches, so the change shows on the PR's diff.
 * `path` turns a usage's file (relative to the scanned directory) into one relative to the repo root.
 */
export function annotations(findings: readonly Finding[], path: (file: string) => string): string[] {
  const out: string[] = [];
  for (const f of findings) {
    const title = `${f.severity} (${CATEGORY_LABEL[categoryOf(f.record)].toLowerCase()}): ${plain(f.record.target)}`;
    const message = `${plain(f.record.summary)}${deadline(f)} Fix: ${plain(f.record.migration)}`;
    for (const u of f.usages) {
      if (out.length === MAX_ANNOTATIONS) return out;
      const props = `file=${escapeProperty(path(u.file))},line=${u.line},col=${u.column + 1},title=${escapeProperty(title)}`;
      out.push(`::${LEVEL[f.severity]} ${props}::${escapeData(message)}`);
    }
  }
  return out;
}

const BADGE: Record<Severity, string> = {
  broken: "🟥 Broken",
  critical: "🔴 Critical",
  high: "🟠 High",
  medium: "🟡 Medium",
  low: "⚪ Low",
};

function deadline(f: Finding): string {
  if (f.daysLeft === undefined || !f.record.effectiveDate) return "";
  if (f.daysLeft <= 0) return ` Stopped working ${f.record.effectiveDate}.`;
  return ` Deadline ${f.record.effectiveDate} (${f.daysLeft} ${f.daysLeft === 1 ? "day" : "days"} left).`;
}

function when(f: Finding): string {
  if (f.daysLeft === undefined || !f.record.effectiveDate) return "No date announced";
  if (f.daysLeft <= 0) return `Stopped working ${f.record.effectiveDate}`;
  return `${f.record.effectiveDate} (${f.daysLeft} ${f.daysLeft === 1 ? "day" : "days"})`;
}

/** Pipes end a table cell, and a newline ends the row. */
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export interface ReportOptions {
  /** Repo-root path for a usage's file, as in `annotations`. */
  path: (file: string) => string;
  /** Links a usage to the file at the commit scanned, e.g. `https://github.com/o/r/blob/<sha>/`. */
  blob?: string;
}

function place(u: Usage, { path, blob }: ReportOptions): string {
  const label = `${path(u.file)}:${u.line}`;
  return blob ? `[\`${label}\`](${blob}${path(u.file)}#L${u.line})` : `\`${label}\``;
}

/** Reviewed records have a page on the site; ones the scan made from a registry notice or an advisory don't. */
const source = (f: Finding) =>
  f.record.origin === "osv"
    ? `[Advisory](${f.record.sourceUrl})`
    : f.record.origin === "registry"
      ? `[${categoryOf(f.record) === "sdk_major" ? "Changelog" : "Registry notice"}](${f.record.sourceUrl})`
      : `[Details](${SITE_URL}/coverage/${f.record.id}) · [Source](${f.record.sourceUrl})`;

/** Markdown for the job summary and the PR comment: a table of findings, then each one's migration notes. */
export function markdownReport(findings: readonly Finding[], options: ReportOptions): string {
  const out = [MARKER];
  if (findings.length === 0) {
    out.push("### Janusbot: no tracked changes affect this code", "");
    out.push(`Checked against every change Janusbot tracks. [See what's covered](${SITE_URL}/coverage).`);
    return out.join("\n");
  }

  const allApi = findings.every((f) => categoryOf(f.record) === "api");
  const noun = `${allApi ? "API " : ""}${findings.length === 1 ? "change affects" : "changes affect"}`;
  out.push(`### Janusbot: ${findings.length} ${noun} this code`, "");
  out.push("| Severity | Category | Change | Deadline | Where |", "|---|---|---|---|---|");
  for (const f of findings) {
    const [first, ...rest] = f.usages;
    const where = first ? `${place(first, options)}${rest.length ? ` +${rest.length} more` : ""}` : "dependency";
    const category = CATEGORY_LABEL[categoryOf(f.record)];
    out.push(`| ${BADGE[f.severity]} | ${category} | ${cell(`${providerLabel(f.record)}: ${f.record.target}`)} | ${cell(when(f))} | ${where} |`);
  }

  out.push("");
  for (const f of findings) {
    out.push(`<details><summary><b>${providerLabel(f.record)}</b>: ${cell(f.record.target)}</summary>`, "");
    out.push(f.record.summary, "", `**Fix:** ${f.record.migration}`, "");
    if (f.record.codemods?.length) out.push(`**Codemod:** ${f.record.codemods.map((c) => `\`${c.command}\``).join(", then ")}`, "");
    if (f.record.scope === "issue") out.push("Too big for one pull request: the Janusbot app opens an issue with a migration plan.", "");
    if (f.usages.length > 1) out.push(...f.usages.map((u) => `- ${place(u, options)}`), "");
    out.push(`${source(f)}${f.record.verified ? "" : " · record not yet verified"}`, "", "</details>");
  }

  out.push("", "---", "");
  out.push(`The Janusbot app makes these changes in a sandbox and opens a fix PR only when your tests pass. When it can't fix one, it opens an issue instead. [Install the app](${installUrl()}).`);
  return out.join("\n");
}
