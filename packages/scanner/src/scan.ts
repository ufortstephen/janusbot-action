import { Lang, parseAsync, type SgNode } from "@ast-grep/napi";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { dependenciesInRange, dependencyUsage, floorVersion, readDependencies, readTransitive } from "./deps.ts";
import { JS_EXTENSIONS, listFiles } from "./files.ts";
import { lineUse, sameMethod, urlUse } from "./http-method.ts";
import { buildInventory } from "./inventory.ts";
import { mavenTransitive } from "./maven-tree.ts";
import { requirementOf, type Requirement, satisfies } from "./prefilter.ts";
import { records as defaultRecords } from "./records/index.ts";
import { advisoryKey, advisoryRecord, installedVersion, lookupAdvisories, minimumFixed, type AdvisoryOptions, type AdvisoryQuery } from "./osv.ts";
import { actionRuntimeRecord, lookupRegistry, registryKey, registryRecord, withActionReleases, type RegistryOptions, type RegistryQuery } from "./registry.ts";
import { requestedUpgradeRecord, sdkMajorRecord } from "./sdk.ts";
import { categoryOf, subjectOf } from "./subject.ts";
import type {
  Advisory,
  AdvisorySeverity,
  ChangeRecord,
  Dependency,
  Ecosystem,
  Finding,
  Inventory,
  Matcher,
  MatcherRequirement,
  RegistryInfo,
  Severity,
  Usage,
} from "./types.ts";

export interface ScanOptions {
  records?: ChangeRecord[];
  /** Date deadlines are measured from. Defaults to today. */
  now?: Date;
  /**
   * Also ask npm and PyPI about every dependency, and report the ones their publishers deprecated, whether or not
   * a reviewed record covers them. Off by default so scans work offline.
   */
  registry?: boolean | RegistryOptions;
  /**
   * Also check every dependency whose exact version is known (from a lockfile or an exact pin) against OSV's
   * security advisories. Off by default, like `registry`.
   */
  advisories?: boolean | AdvisoryOptions;
  /**
   * Packages someone asked to upgrade: each one a major behind gets a finding that bumps it to the latest, whether or
   * not it's a tracked SDK. Needs `registry`, which says what the latest is.
   */
  upgrades?: { name: string; ecosystem: Ecosystem; target?: string }[];
  /**
   * Also upgrade, unasked, up to this many dependencies a major version behind, the furthest behind first, as if each
   * were asked for. Each is a full fix, so the cap keeps one scan from taking every sandbox. Needs `registry`.
   */
  upgradeMajors?: number;
}

export interface ScanResult {
  root: string;
  filesScanned: number;
  dependencies: Dependency[];
  findings: Finding[];
  /** The packages and models the repo uses, tagged with the findings that touch them. */
  inventory: Inventory;
}

interface SourceFile {
  path: string;
  lines: string[];
  /** Parsed tree for JS/TS files; other languages only get string matching. */
  root?: SgNode;
  /** String literals in the file with their positions, and their nodes in parsed files. */
  strings: { value: string; line: number; column: number; snippet: string; node?: SgNode }[];
}

export async function scanRepo(root: string, options: ScanOptions = {}): Promise<ScanResult> {
  const records = options.records ?? defaultRecords;
  const now = options.now ?? new Date();
  const { sources, manifests, others } = await listFiles(root);
  const declared = await readDependencies(root, manifests);
  // Which release an action's ref (`v4`, a commit) runs is known only once its repository's tags are read.
  // A rescan of an action's record resolves them too: a step pinned to a commit is matched only that way.
  const resolveActions = options.advisories || options.registry || records.some((r) => r.matchers.some((m) => m.type === "dependency" && m.ecosystem === "actions"));
  const dependencies = resolveActions ? await withActionReleases(declared, typeof options.registry === "object" ? options.registry : {}) : declared;
  // Packages installed only for other packages: checked for advisories, and matched by the records that ask for them
  // (an advisory on one, when a fix is rescanned). Every other check reads only what the repo declares.
  const transitive = options.advisories || records.some(reachesTransitive) ? await readTransitive(root, manifests, dependencies) : [];
  // Maven and Gradle builds without a lockfile: worked out from the POMs on Maven Central.
  if (options.advisories || records.some((r) => reachesTransitive(r) && r.ecosystem === "maven")) {
    const lookup = typeof options.advisories === "object" ? options.advisories : {};
    const tree = await mavenTransitive(root, manifests, dependencies, { fetch: lookup.fetch, cache: lookup.cache }).catch(() => []);
    const listed = new Set(transitive.map((d) => `${d.ecosystem}:${d.name}@${d.range}`));
    transitive.push(...tree.filter((d) => !listed.has(`maven:${d.name}@${d.range}`)));
  }
  const installed = [...dependencies, ...transitive];

  const applicable = records.filter(
    (r) =>
      !r.appliesTo ||
      dependenciesInRange(reachesTransitive(r) ? installed : dependencies, r.appliesTo.package, r.appliesTo.range, r.ecosystem).length > 0,
  );

  // Each record's code matchers, with the text a file needs before it's worth running them.
  const plans = applicable.map((record) => ({
    record,
    code: record.matchers.flatMap((m) =>
      m.type === "dependency" || m.type === "file" || (m.type === "ast" && m.requires && !declares(dependencies, m.requires))
        ? []
        : [{ matcher: m, needs: m.type === "ast" ? requirementOf(m) : ([] as Requirement) }],
    ),
  }));
  const found = new Map<ChangeRecord, Usage[]>(applicable.map((r) => [r, []]));
  const strings: { file: string; value: string; line: number }[] = [];
  let filesScanned = 0;

  // One file at a time per worker: parse, match, keep the results, drop the tree. Holding every tree at once
  // took gigabytes on big repos.
  await eachLimit(sources, PARALLEL, async (path) => {
    const text = await readFile(join(root, path), "utf8");
    const file = await loadSource(path, text);
    if (!file) return;
    filesScanned++;
    for (const { record, code } of plans) {
      for (const { matcher, needs } of code) {
        if (satisfies(text, needs)) found.get(record)!.push(...matchFile(file, matcher));
      }
    }
    for (const x of file.strings) strings.push({ file: path, value: x.value, line: x.line });
  });

  const findings: Finding[] = [];
  for (const record of applicable) {
    const usages = found.get(record)!;
    for (const matcher of record.matchers) {
      if (matcher.type === "file" && (!matcher.requires || declares(dependencies, matcher.requires))) {
        usages.push(...(await matchPaths(root, [...sources, ...manifests, ...others], matcher)));
      }
      if (matcher.type !== "dependency") continue;
      for (const dep of dependenciesInRange(matcher.transitive ? installed : dependencies, matcher.package, matcher.range, matcher.ecosystem)) {
        usages.push(await dependencyUsage(root, dep));
      }
    }
    if (usages.length === 0) continue;
    findings.push({ record, usages: dedupe(usages), ...assess(record, now) });
  }

  const registry = options.registry ? await checkRegistry(dependencies, options.registry === true ? {} : options.registry) : undefined;
  if (registry) findings.push(...(await registryFindings(root, dependencies, registry, findings, now)));
  if (registry) findings.push(...(await actionRuntimeFindings(root, dependencies, registry, now)));
  const requested = new Map((options.upgrades ?? []).map((u) => [registryKey(u.ecosystem, u.name), u.target] as const));
  if (registry) findings.push(...(await sdkMajorFindings(root, dependencies, registry, findings, now, requested, options.upgradeMajors ?? 0)));
  if (options.advisories) {
    findings.push(...(await advisoryFindings(root, dependencies, transitive, options.advisories === true ? {} : options.advisories, now)));
  }
  foldDeprecatedVersions(findings);

  findings.sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity),
  );
  // Workers finish in any order; sort so the inventory's "first place" is stable from scan to scan.
  strings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const inventory = buildInventory(dependencies, strings, findings, registry);
  return { root, filesScanned, dependencies, findings, inventory };
}

/** Whether the repo declares the package a matcher needs, at any version. */
const declares = (deps: Dependency[], r: MatcherRequirement) =>
  deps.some((d) => d.name === r.package && d.ecosystem === (r.ecosystem ?? "npm"));

/** Ranges that point somewhere other than the registry. Looking those up would send private names to npm. */
const LOCAL_RANGE = /^(workspace|file|link|portal|git|git\+\w+|github|https?|npm):|^[./~]|\//;

/** One lookup per package, using the first range the repo declares for it. */
function checkRegistry(dependencies: Dependency[], options: RegistryOptions) {
  const queries = new Map<string, RegistryQuery>();
  for (const d of dependencies) {
    // `engines.node` is the runtime, not the npm package called node.
    if (LOCAL_RANGE.test(d.range) || d.source === "engines") continue;
    const key = registryKey(d.ecosystem, d.name);
    if (!queries.has(key)) queries.set(key, { name: d.name, ecosystem: d.ecosystem, range: d.range });
    // Each of an action repository's subdirectories in use has its own action.yml, and its own runtime.
    if (d.ecosystem === "actions") {
      const q = queries.get(key)!;
      q.paths = [...new Set([...(q.paths ?? []), d.path ?? ""])].sort();
    }
  }
  return lookupRegistry([...queries.values()], options);
}

/** Findings for deprecation notices, skipping packages a reviewed record already flags as deprecated. */
async function registryFindings(
  root: string,
  dependencies: Dependency[],
  registry: Map<string, RegistryInfo>,
  reviewed: Finding[],
  now: Date,
): Promise<Finding[]> {
  const covered = new Set(reviewed.filter((f) => f.record.kind === "deprecated").map((f) => subjectOf(f.record)));
  const out: Finding[] = [];
  const done = new Set<string>();
  for (const d of dependencies) {
    const key = registryKey(d.ecosystem, d.name);
    const info = registry.get(key);
    if (done.has(key) || !info?.deprecated || covered.has(d.name)) continue;
    done.add(key);
    const made = registryRecord(d, info);
    if (!made) continue;
    const declared = dependencies.filter((x) => x.ecosystem === d.ecosystem && x.name === d.name);
    const record = withDev(made, declared);
    const usages = await Promise.all(declared.map((x) => dependencyUsage(root, x)));
    out.push({ record, usages: dedupe(usages), ...assess(record, now) });
  }
  return out;
}

/** Actions whose release in use runs on a Node.js GitHub retired or that reached end of life. */
async function actionRuntimeFindings(root: string, dependencies: Dependency[], registry: Map<string, RegistryInfo>, now: Date): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const name of new Set(dependencies.filter((d) => d.ecosystem === "actions").map((d) => d.name))) {
    const info = registry.get(registryKey("actions", name));
    const record = info && actionRuntimeRecord({ name }, info);
    if (!record) continue;
    const uses = dependencies.filter((d) => d.ecosystem === "actions" && d.name === name);
    const usages = await Promise.all(uses.map((d) => dependencyUsage(root, d)));
    out.push({ record, usages: dedupe(usages), ...assess(record, now) });
  }
  return out;
}

/**
 * Newer majors of tracked SDKs, for packages no reviewed SDK-major record already matched. The reviewed records
 * describe the breaking changes; these only say a jump exists.
 */
async function sdkMajorFindings(
  root: string,
  dependencies: Dependency[],
  registry: Map<string, RegistryInfo>,
  reviewed: Finding[],
  now: Date,
  /** Asked-for upgrades, each with the version it was asked for (none: the latest). */
  requested: Map<string, string | undefined> = new Map(),
  /** How many more a major behind to upgrade unasked (`ScanOptions.upgradeMajors`). */
  unasked = 0,
): Promise<Finding[]> {
  // The furthest behind first, so the cap goes where it matters most.
  if (unasked > 0) {
    const behind = (d: Dependency) => registry.get(registryKey(d.ecosystem, d.name))?.behind ?? 0;
    dependencies = [...dependencies].sort((a, b) => behind(b) - behind(a));
  }
  const covered = new Set(
    reviewed.filter((f) => categoryOf(f.record) === "sdk_major").map((f) => registryKey(f.record.ecosystem ?? "npm", subjectOf(f.record) ?? "")),
  );
  const out: Finding[] = [];
  const done = new Set<string>();
  for (const d of dependencies) {
    const key = registryKey(d.ecosystem, d.name);
    const info = registry.get(key);
    if (done.has(key) || !info || covered.has(key) || d.source) continue;
    done.add(key);
    let record = sdkMajorRecord(d, info) ?? (requested.has(key) ? requestedUpgradeRecord(d, info, requested.get(key)) : undefined);
    if (!record && unasked > 0 && (info.behind ?? 0) > 0) {
      record = requestedUpgradeRecord(d, info);
      if (record) unasked--;
    }
    if (!record) continue;
    const declared = dependencies.filter((x) => x.ecosystem === d.ecosystem && x.name === d.name && !x.source);
    record = withDev(record, declared);
    const usages = await Promise.all(declared.map((x) => dependencyUsage(root, x)));
    out.push({ record, usages: dedupe(usages), ...assess(record, now) });
  }
  return out;
}

/**
 * One upgrade, not two: a version both deprecated by its publisher and under a security advisory is the same line to
 * change, and two findings for it open two pull requests that conflict with each other. The advisory's finding keeps
 * it (security first, with the version that clears every advisory) and says the version is deprecated too. A whole
 * package deprecated needs a replacement rather than an upgrade, so that one stays its own finding.
 */
export function foldDeprecatedVersions(findings: Finding[]): void {
  for (const sec of findings.filter((f) => f.record.origin === "osv" && f.record.upgrade)) {
    const i = findings.findIndex(
      (f) =>
        f.record.origin === "registry" &&
        f.record.kind === "deprecated" &&
        f.record.appliesTo &&
        f.record.ecosystem === sec.record.ecosystem &&
        f.record.subject === sec.record.subject,
    );
    if (i < 0) continue;
    const dep = findings[i]!;
    findings.splice(i, 1);
    sec.record = { ...sec.record, summary: `${sec.record.summary} The publisher has also deprecated this version.` };
    if (SEVERITY_ORDER.indexOf(dep.severity) < SEVERITY_ORDER.indexOf(sec.severity)) sec.severity = dep.severity;
    sec.usages = dedupe([...sec.usages, ...dep.usages]);
  }
}

/**
 * Dependencies with published security advisories at the version the repo installs. A package declared and
 * vulnerable is one finding, as declared. One installed only for others (`transitive`) is one finding for every
 * vulnerable version of it, with the shortest chain that pulls one in.
 */
async function advisoryFindings(root: string, dependencies: Dependency[], transitive: Dependency[], options: AdvisoryOptions, now: Date): Promise<Finding[]> {
  const queries: (AdvisoryQuery & { dep: Dependency })[] = [];
  // Declared ones first: they win a package both declared and pulled in, and come first under the lookup's limit.
  for (const d of [...dependencies, ...transitive]) {
    if (LOCAL_RANGE.test(d.declared ?? d.range) || d.source === "engines") continue;
    // With no lockfile, the lowest version the range allows: a fresh install may get it.
    const version = installedVersion(d) ?? floorVersion(d);
    if (version) queries.push({ name: d.name, ecosystem: d.ecosystem, version, dep: d });
  }
  if (queries.length === 0) return [];
  const found = await lookupAdvisories(queries, options);
  const out: Finding[] = [];
  const done = new Set<string>();
  for (const q of queries) {
    const key = registryKey(q.ecosystem, q.name);
    const advisories = found.get(advisoryKey(q));
    if (!advisories || done.has(key)) continue;
    done.add(key);
    // Every vulnerable copy the lockfile installs for other packages, at a version the declared one isn't.
    const copies = queries.filter(
      (x) => x.dep.via && registryKey(x.ecosystem, x.name) === key && found.has(advisoryKey(x)) && (q.dep.via || x.version !== q.version),
    );
    const hits = q.dep.via ? copies : [q, ...copies];
    const merged = new Map<string, Advisory>();
    for (const x of hits) for (const a of found.get(advisoryKey(x))!) if (!merged.has(a.id)) merged.set(a.id, a);
    const all = [...merged.values()].sort((a, b) => ADVISORY_RANK.indexOf(a.severity) - ADVISORY_RANK.indexOf(b.severity));
    // Each copy's own lowest fix, from the advisories that affect that version.
    const fixes = hits.map((x) => ({ version: x.version, to: minimumFixed(found.get(advisoryKey(x))!, x.ecosystem) }));
    // The shortest chain the lockfile names; one it doesn't name (`via: []`) only when none does.
    const chainLength = (x: (typeof hits)[number]) => x.dep.via!.length || Infinity;
    const lead = q.dep.via ? hits.reduce((a, b) => (chainLength(b) < chainLength(a) ? b : a)) : q;
    const allows = !installedVersion(q.dep) && !q.dep.via ? q.dep.range : undefined;
    const made = advisoryRecord(lead.dep, hits.map((x) => x.version), all, { fixes, nested: !q.dep.via && copies.length > 0, ...(allows && { allows }) });
    const declared = q.dep.via
      ? []
      : dependencies.filter((x) => x.ecosystem === q.ecosystem && x.name === q.name && (installedVersion(x) ?? floorVersion(x)) === q.version);
    const record = withDev(made, [...declared, ...copies.map((x) => x.dep)]);
    const usages = await Promise.all([...declared, ...copies.map((x) => x.dep)].map((x) => dependencyUsage(root, x)));
    out.push({ record, usages: dedupe(usages), ...assess(record, now) });
  }
  return out;
}

const ADVISORY_RANK: AdvisorySeverity[] = ["critical", "high", "moderate", "low", "unknown"];

/** The record marked `devOnly` when every dependency it's about is only for development and tests. */
const withDev = (record: ChangeRecord, deps: Dependency[]): ChangeRecord => 
  deps.length > 0 && deps.every((d) => d.dev) ? { ...record, devOnly: true, summary: `${record.summary} Only development and tests install it.` } : record;

/** Whether a record's dependency matchers reach packages installed only for others. */
const reachesTransitive = (r: ChangeRecord) => r.matchers.some((m) => m.type === "dependency" && m.transitive);

/** Lines matching a `file` matcher, in files whose path matches. Files too big to be config are skipped. */
async function matchPaths(root: string, paths: string[], matcher: Extract<Matcher, { type: "file" }>): Promise<Usage[]> {
  const out: Usage[] = [];
  for (const path of paths) {
    if (!matcher.path.test(path)) continue;
    try {
      if ((await stat(join(root, path))).size > 1_000_000) continue;
      const lines = (await readFile(join(root, path), "utf8")).split("\n");
      if (!matcher.regex) {
        out.push({ file: path, line: 1, column: 0, snippet: lines[0]?.trim() ?? "" });
        continue;
      }
      if (matcher.classes) {
        out.push(...matchClasses(path, lines, matcher.regex));
        continue;
      }
      lines.forEach((text, i) => {
        const m = matcher.regex!.exec(text);
        if (m) out.push({ file: path, line: i + 1, column: m.index, snippet: text.trim() });
      });
    } catch {
      // Unreadable: skip it.
    }
  }
  return out;
}

/**
 * Strings, template literals and `@apply` rules: where class names can be. Comments are skipped first, so a quote
 * inside one doesn't open a string. Rough on purpose: it reads templates and stylesheets in every language.
 */
const CLASS_SPAN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->)|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|@apply\b[^;}\n]*/g;

/** One usage per line where `regex` matches inside a class span. */
export function matchClasses(file: string, lines: string[], regex: RegExp): Usage[] {
  const text = lines.join("\n");
  const starts = [0];
  for (const line of lines) starts.push(starts.at(-1)! + line.length + 1);
  const lineAt = (offset: number) => {
    let i = 0;
    while (starts[i + 1]! <= offset) i++;
    return i;
  };
  const global = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : `${regex.flags}g`);
  const seen = new Set<number>();
  const out: Usage[] = [];
  for (const span of text.matchAll(CLASS_SPAN)) {
    if (span[1]) continue;
    for (const m of span[0].matchAll(global)) {
      const offset = span.index + m.index;
      const i = lineAt(offset);
      if (seen.has(i)) continue;
      seen.add(i);
      out.push({ file, line: i + 1, column: offset - starts[i]!, snippet: lines[i]!.trim() });
    }
  }
  return out;
}

/** Files parsed at once. ast-grep parses off the main thread, so this is real parallelism. */
const PARALLEL = 8;

async function eachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

async function loadSource(path: string, text: string): Promise<SourceFile | undefined> {
  const ext = path.slice(path.lastIndexOf("."));
  const lines = text.split("\n");
  if (!JS_EXTENSIONS.includes(ext)) return { path, lines, strings: [...quotedLiterals(lines, ext), ...importTargets(lines, ext)] };

  const lang = ext === ".tsx" ? Lang.Tsx : [".ts", ".mts", ".cts"].includes(ext) ? Lang.TypeScript : Lang.JavaScript;
  let root: SgNode;
  try {
    root = (await parseAsync(lang, text)).root();
  } catch {
    return undefined;
  }
  const strings = root.findAll({ rule: { any: [{ kind: "string" }, { kind: "template_string" }] } }).map((node) => {
    const { line, column } = node.range().start;
    return { value: node.text().slice(1, -1), line: line + 1, column, snippet: lines[line]?.trim() ?? "", node };
  });
  return { path, lines, root, strings };
}

/**
 * How each unparsed language writes a one-line string. Single quotes are strings in Python and Ruby only; elsewhere
 * they're characters (Java, Kotlin, C#) or lifetimes (Rust), and reading them as strings would swallow real ones.
 */
const LITERAL: Record<string, RegExp> = {
  ".py": /(["'])((?:\\.|(?!\1).)*)\1/g,
  ".rb": /(["'])((?:\\.|(?!\1).)*)\1/g,
  ".go": /(["`])((?:\\.|(?!\1).)*)\1/g,
};
const DOUBLE_QUOTED = /(")((?:\\.|(?!\1).)*)\1/g;

/** Rough string-literal extraction for languages we don't parse. */
export function quotedLiterals(lines: string[], ext = ".py"): SourceFile["strings"] {
  const out: SourceFile["strings"] = [];
  const literal = LITERAL[ext] ?? DOUBLE_QUOTED;
  lines.forEach((line, i) => {
    for (const m of line.matchAll(literal)) {
      out.push({ value: m[2] ?? "", line: i + 1, column: m.index, snippet: line.trim() });
    }
  });
  return out;
}

/**
 * What a file imports where the language doesn't write it as a string: Java and Kotlin `import com.stripe.Stripe`,
 * C# `using Stripe.Checkout;`, Rust `use async_openai::Client;`. Each counts as a string literal, so a record's
 * string matcher can find the import. Go and Python (`import "github.com/…"`, `from openai import`) need nothing:
 * Go's are strings already, and Python's are matched by records as they are written.
 */
const IMPORT: Record<string, RegExp> = {
  ".java": /^\s*import\s+(?:static\s+)?([\w.]+(?:\.\*)?)\s*;/,
  ".kt": /^\s*import\s+([\w.`]+(?:\.\*)?)/,
  ".cs": /^\s*(?:global\s+)?using\s+(?:static\s+)?(?:\w+\s*=\s*)?([\w.]+)\s*;/,
  ".rs": /^\s*(?:pub\s+)?(?:use|extern\s+crate)\s+([\w:]+)/,
};

export function importTargets(lines: string[], ext: string): SourceFile["strings"] {
  const pattern = IMPORT[ext];
  if (!pattern) return [];
  const out: SourceFile["strings"] = [];
  lines.forEach((line, i) => {
    const m = pattern.exec(line);
    if (m?.[1]) out.push({ value: m[1].replace(/`/g, "").replace(/::$/, ""), line: i + 1, column: m.index + m[0].indexOf(m[1]), snippet: line.trim() });
  });
  return out;
}

function matchFile(file: SourceFile, matcher: Exclude<Matcher, { type: "dependency" } | { type: "file" }>): Usage[] {
  if (matcher.type === "string") {
    return file.strings
      .filter(
        (s) =>
          matcher.regex.test(s.value) &&
          (!matcher.method || sendsMethod(file, s, matcher.method)) &&
          (!matcher.model || usedAsModel(file, s)),
      )
      .map(({ line, column, snippet }) => ({ file: file.path, line, column, snippet }));
  }
  if (!file.root) return [];
  let nodes: SgNode[];
  try {
    nodes = "pattern" in matcher ? file.root.findAll(matcher.pattern) : file.root.findAll({ rule: matcher.rule });
  } catch {
    // The rule uses a node kind this file's grammar lacks (e.g. TS-only types in a .js file).
    return [];
  }
  return nodes.map((node) => {
    const { line, column } = node.range().start;
    return { file: file.path, line: line + 1, column, snippet: file.lines[line]?.trim() ?? "" };
  });
}

/** Whether a literal could be sent with `method`: not when it defines a route or is clearly sent with another one. */
function sendsMethod(file: SourceFile, s: SourceFile["strings"][number], method: string): boolean {
  const use = s.node ? urlUse(s.node) : lineUse(file.lines[s.line - 1]?.slice(0, s.column) ?? "");
  return use === undefined || (use !== "route" && use.methods.some((m) => sameMethod(m, method)));
}

/** OpenAI's o-series IDs (o1, o3-mini, o4-mini-2025-04-16) are short enough to be anything: a message id, a label. */
const AMBIGUOUS_MODEL = /^(?:[\w-]+\/)?o\d+(?:-[a-z]+)?(?:-\d{4}-\d{2}-\d{2})?$/;
const SAYS_MODEL = /model|engine|deployment/i;
/** Where a literal's meaning is settled: the pair, declaration, comparison or call it's part of. */
const CONTEXT_KINDS = new Set([
  "pair",
  "variable_declarator",
  "assignment_expression",
  "binary_expression",
  "call_expression",
  "switch_statement",
  "public_field_definition",
  "required_parameter",
  "optional_parameter",
]);

/**
 * Whether a model ID literal is a model being used. A key in a lookup table (`{ 'gpt-4o': { input: 2.5 } }`) or a
 * lookup into one (`PRICES['gpt-4o']`) is data that outlives the model, like pricing for old usage. An ambiguous
 * short ID only counts where its context names a model.
 */
function usedAsModel(file: SourceFile, s: SourceFile["strings"][number]): boolean {
  const ambiguous = AMBIGUOUS_MODEL.test(s.value);
  if (!s.node) {
    // Languages without a parse: a dict key is followed by a colon; an ambiguous ID needs "model" before it on the line.
    const line = file.lines[s.line - 1] ?? "";
    const after = line.slice(s.column + s.value.length + 2);
    if (/^\s*:/.test(after)) return false;
    return !ambiguous || SAYS_MODEL.test(line.slice(0, s.column));
  }
  const parent = s.node.parent();
  if (parent?.kind() === "pair" && parent.field("key")?.id() === s.node.id()) return false;
  if (parent?.kind() === "subscript_expression" && parent.field("index")?.id() === s.node.id()) return false;
  if (!ambiguous) return true;
  let context = parent;
  while (context && !CONTEXT_KINDS.has(String(context.kind()))) context = context.parent();
  if (!context) return false;
  // The literal itself can't vouch for itself: `id: 'o1'` mustn't pass because the file mentions models elsewhere.
  const text = context.text().replace(s.node.text(), "");
  return SAYS_MODEL.test(text.length > 400 ? text.slice(0, 400) : text);
}

function dedupe(usages: Usage[]): Usage[] {
  const seen = new Map<string, Usage>();
  for (const u of usages) {
    const key = `${u.file}:${u.line}`;
    if (!seen.has(key)) seen.set(key, u);
  }
  return [...seen.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

export const SEVERITY_ORDER: Severity[] = ["broken", "critical", "high", "medium", "low"];
const DAY_MS = 86_400_000;

/** An advisory's rating as a finding severity. Unrated ones count as medium rather than being hidden. */
const ADVISORY_SEVERITY: Record<AdvisorySeverity, Severity> = { critical: "critical", high: "high", moderate: "medium", low: "low", unknown: "medium" };

/** A step lower for what only development and tests use: it can't break production. */
function assess(record: ChangeRecord, now: Date): { severity: Severity; daysLeft?: number } {
  const found = assessed(record, now);
  // Malware runs wherever it's installed, developers' machines and CI included.
  if (!record.devOnly || record.malicious) return found;
  const lower = SEVERITY_ORDER[Math.min(SEVERITY_ORDER.indexOf(found.severity) + 1, SEVERITY_ORDER.length - 1)]!;
  return { ...found, severity: lower };
}

function assessed(record: ChangeRecord, now: Date): { severity: Severity; daysLeft?: number } {
  const daysLeft = record.effectiveDate
    ? Math.ceil((Date.parse(record.effectiveDate) - now.getTime()) / DAY_MS)
    : undefined;

  switch (record.kind) {
    case "removed":
      if (daysLeft === undefined) return { severity: "high" };
      if (daysLeft <= 0) return { severity: "broken", daysLeft };
      if (daysLeft <= 30) return { severity: "critical", daysLeft };
      if (daysLeft <= 90) return { severity: "high", daysLeft };
      return { severity: "medium", daysLeft };
    case "deprecated":
      return { severity: daysLeft !== undefined && daysLeft <= 90 ? "high" : "medium", daysLeft };
    case "renamed":
    case "signature_changed":
      return { severity: "medium", daysLeft };
    case "new_version":
      return { severity: "low", daysLeft };
    case "vulnerable":
      return { severity: ADVISORY_SEVERITY[record.advisories?.[0]?.severity ?? "unknown"], daysLeft };
  }
}
