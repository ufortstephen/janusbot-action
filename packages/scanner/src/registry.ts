import semver from "semver";
import { cached, defaultCache, type LookupCache } from "./cache.ts";
import { semverRange } from "./deps.ts";
import { ECOSYSTEM, majorOf, mavenParts } from "./ecosystems.ts";
import type { ChangeRecord, Dependency, Ecosystem, RegistryInfo } from "./types.ts";

export interface RegistryOptions {
  /** Swappable for tests. */
  fetch?: typeof fetch;
  concurrency?: number;
  timeoutMs?: number;
  /** Most packages to look up in one scan; the rest are left unchecked. */
  limit?: number;
  /** Where answers are kept between scans. Defaults to an in-memory cache unless `fetch` is swapped. */
  cache?: LookupCache;
}

/** How long a registry answer is reused. Deprecations and new releases show up within this long. */
export const REGISTRY_TTL_MS = 6 * 60 * 60 * 1000;

/** What to look up: a package, and the version or range the repo declares (the latest release when omitted). */
export interface RegistryQuery {
  name: string;
  ecosystem: Ecosystem;
  range?: string;
  /** For actions: the subdirectories of the repository in use, `""` for the action at its top. Defaults to the top. */
  paths?: string[];
}

export const registryKey = (ecosystem: Ecosystem, name: string) => `${ecosystem}:${name}`;

/**
 * Asks each package's registry about it (npm, PyPI, the Go module proxy, crates.io, RubyGems, Maven Central, NuGet,
 * Packagist, pub.dev, Hex, and the git tags of Swift packages and GitHub Actions):
 * its latest release, and whether the publisher deprecated the version in use or the whole package. Lookups that
 * fail or time out are skipped, so a scan never fails because a registry is slow.
 */
export async function lookupRegistry(queries: RegistryQuery[], options: RegistryOptions = {}): Promise<Map<string, RegistryInfo>> {
  const get = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const pending = queries.slice(0, options.limit ?? 400);
  const out = new Map<string, RegistryInfo>();
  const cache = options.cache ?? (options.fetch ? undefined : defaultCache);

  const worker = async () => {
    for (let q = pending.shift(); q; q = pending.shift()) {
      try {
        const info = await cached(cache, `registry:${q.ecosystem}:${q.name}:${q.range ?? ""}${q.paths?.length ? `:${q.paths.join(",")}` : ""}`, REGISTRY_TTL_MS, () => LOOKUP[q.ecosystem](get, q, timeoutMs));
        if (info) out.set(registryKey(q.ecosystem, q.name), info);
      } catch {
        // Unreachable, unknown or malformed: leave it unchecked.
      }
    }
  };
  await Promise.all(Array.from({ length: options.concurrency ?? 8 }, worker));
  return out;
}

/** crates.io refuses requests without a User-Agent that says who's asking. */
const USER_AGENT = "janusbot (https://janusbot.io)";

async function json(get: typeof fetch, url: string, timeoutMs: number, accept = "application/json") {
  const res = await get(url, { headers: { accept, "user-agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  return res.ok ? res.json() : undefined;
}

async function text(get: typeof fetch, url: string, timeoutMs: number) {
  const res = await get(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  return res.ok ? res.text() : undefined;
}

type Lookup = (get: typeof fetch, q: RegistryQuery, timeoutMs: number) => Promise<RegistryInfo | undefined>;

/** How many majors `resolved` is behind `latest`, when both start with a number. */
const majorsBehind = (latest?: string, resolved?: string) => {
  const behind = majorOf(latest ?? "") - majorOf(resolved ?? "");
  return Number.isFinite(behind) ? Math.max(0, behind) : undefined;
};

/** The highest of `versions` the declared range allows, or the range itself when it's one exact version. */
function resolve(q: RegistryQuery, versions: string[], latest?: string): string | undefined {
  if (q.range === undefined) return latest;
  const range = semverRange(q.range, q.ecosystem);
  if (!range) return undefined;
  if (semver.valid(range)) return versions.find((v) => semver.valid(v) === range) ?? q.range.replace(/^[=\s]+/, "");
  const byLoose = new Map(versions.flatMap((v) => (semver.valid(v) ? [[semver.valid(v)!, v] as const] : [])));
  const best = semver.maxSatisfying([...byLoose.keys()], range);
  return best ? byLoose.get(best) : undefined;
}

interface Packument {
  "dist-tags"?: { latest?: string };
  versions?: Record<string, { deprecated?: string }>;
}

async function npm(get: typeof fetch, q: RegistryQuery, timeoutMs: number): Promise<RegistryInfo | undefined> {
  // The abbreviated document has every version's deprecation notice without the readmes.
  const url = `https://registry.npmjs.org/${q.name.replace("/", "%2f")}`;
  const doc: Packument | undefined = await json(get, url, timeoutMs, "application/vnd.npm.install-v1+json");
  const versions = doc?.versions;
  if (!versions) return undefined;
  const latest = doc["dist-tags"]?.latest;
  const range = q.range && semver.validRange(q.range) ? q.range : undefined;
  const resolved = q.range === undefined ? latest : range ? (semver.maxSatisfying(Object.keys(versions), range) ?? undefined) : undefined;
  const notice = (v?: string) => (v ? versions[v]?.deprecated || undefined : undefined);
  const wholeNotice = notice(latest);
  const deprecated = notice(resolved) ?? wholeNotice;
  return {
    latest,
    resolved,
    deprecated,
    whole: deprecated ? Boolean(wholeNotice) : undefined,
    behind: resolved && latest ? Math.max(0, semver.major(latest) - semver.major(resolved)) : undefined,
  };
}

interface PypiDoc {
  info?: { version?: string; classifiers?: string[] };
  releases?: Record<string, { yanked?: boolean; yanked_reason?: string | null }[]>;
}

async function pypi(get: typeof fetch, q: RegistryQuery, timeoutMs: number): Promise<RegistryInfo | undefined> {
  const doc: PypiDoc | undefined = await json(get, `https://pypi.org/pypi/${q.name}/json`, timeoutMs);
  if (!doc?.info) return undefined;
  const latest = doc.info.version;
  const pin = q.range ? /^===?([^,]+)$/.exec(q.range)?.[1] : latest;
  const files = pin ? doc.releases?.[pin] : undefined;
  const inactive = doc.info.classifiers?.includes("Development Status :: 7 - Inactive");
  const yanked = files?.length && files.every((f) => f.yanked);
  const deprecated = inactive
    ? "The maintainers marked this project inactive."
    : yanked
      ? `Version ${pin} was yanked${files[0]?.yanked_reason ? `: ${files[0].yanked_reason}` : "."}`
      : undefined;
  const major = (v?: string) => (v ? Number.parseInt(v, 10) : NaN);
  const behind = major(latest) - major(pin);
  return {
    latest,
    resolved: pin,
    deprecated,
    whole: deprecated ? Boolean(inactive) : undefined,
    behind: Number.isFinite(behind) ? Math.max(0, behind) : undefined,
  };
}

/** Module paths on the Go proxy write each capital as `!` and its lower case. */
const goEscape = (path: string) => path.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`);

/** The `// Deprecated:` paragraph above a go.mod's `module` line, or the comment after it on the same line. */
export function goDeprecation(mod: string): string | undefined {
  const lines = mod.split("\n");
  const at = lines.findIndex((l) => /^module\s/.test(l.trim()));
  if (at === -1) return undefined;
  const inline = /\/\/\s*Deprecated:\s*(.+)$/.exec(lines[at]!)?.[1];
  if (inline) return inline.trim();
  const comment: string[] = [];
  for (let i = at - 1; i >= 0 && lines[i]!.trim().startsWith("//"); i--) comment.unshift(lines[i]!.trim().replace(/^\/\/\s?/, ""));
  const start = comment.findIndex((l) => l.startsWith("Deprecated:"));
  if (start === -1) return undefined;
  return comment.slice(start).join(" ").replace(/^Deprecated:\s*/, "").trim() || undefined;
}

/**
 * The Go module proxy: the latest version, and the `// Deprecated:` comment a module's own go.mod carries once its
 * authors retire it (https://go.dev/ref/mod#go-mod-file-module-deprecation). The proxy doesn't list deprecations
 * per version.
 */
const go: Lookup = async (get, q, timeoutMs) => {
  const base = `https://proxy.golang.org/${goEscape(q.name)}/@v`;
  const latestDoc: { Version?: string } | undefined = await json(get, `https://proxy.golang.org/${goEscape(q.name)}/@latest`, timeoutMs);
  const latest = latestDoc?.Version;
  if (!latest) return undefined;
  const mod = await text(get, `${base}/${latest}.mod`, timeoutMs).catch(() => undefined);
  const notice = mod ? goDeprecation(mod) : undefined;
  const resolved = q.range === undefined ? latest : q.range;
  return { latest, resolved, deprecated: notice || undefined, whole: notice ? true : undefined, behind: majorsBehind(latest, resolved) };
};

/** crates.io: the newest stable release, and whether the version in use was yanked. Crates have no deprecation flag. */
const cargo: Lookup = async (get, q, timeoutMs) => {
  const doc: { crate?: { max_stable_version?: string; max_version?: string }; versions?: { num: string; yanked?: boolean }[] } | undefined = await json(
    get,
    `https://crates.io/api/v1/crates/${encodeURIComponent(q.name)}`,
    timeoutMs,
  );
  if (!doc?.crate) return undefined;
  const latest = doc.crate.max_stable_version || doc.crate.max_version;
  const versions = doc.versions ?? [];
  const resolved = resolve(q, versions.filter((v) => !v.yanked).map((v) => v.num), latest) ?? resolve(q, versions.map((v) => v.num), latest);
  const yanked = resolved ? versions.find((v) => v.num === resolved)?.yanked : false;
  return {
    latest,
    resolved,
    deprecated: yanked ? `Version ${resolved} was yanked from crates.io.` : undefined,
    whole: yanked ? false : undefined,
    behind: majorsBehind(latest, resolved),
  };
};

/** RubyGems: the latest release, and whether the version in use is gone from the gem's list (yanked). */
const rubygems: Lookup = async (get, q, timeoutMs) => {
  const doc: { version?: string } | undefined = await json(get, `https://rubygems.org/api/v1/gems/${encodeURIComponent(q.name)}.json`, timeoutMs);
  const latest = doc?.version;
  if (!latest) return undefined;
  let resolved = q.range === undefined ? latest : undefined;
  let yanked = false;
  if (q.range !== undefined) {
    const list: { number: string }[] | undefined = await json(get, `https://rubygems.org/api/v1/versions/${encodeURIComponent(q.name)}.json`, timeoutMs);
    const versions = (list ?? []).map((v) => v.number);
    resolved = resolve(q, versions, latest);
    // An exact version the list doesn't have any more was yanked.
    const exact = semverRange(q.range, "rubygems");
    if (list && exact && semver.valid(exact) && !versions.some((v) => semver.valid(semver.coerce(v)) === exact || v === q.range!.trim())) {
      resolved = q.range.trim().replace(/^=\s*/, "");
      yanked = true;
    }
  }
  return {
    latest,
    resolved,
    deprecated: yanked ? `Version ${resolved} was yanked from RubyGems.` : undefined,
    whole: yanked ? false : undefined,
    behind: majorsBehind(latest, resolved),
  };
};

/** Maven Central: the latest release from the artifact's maven-metadata.xml. Maven has no deprecation flag. */
const maven: Lookup = async (get, q, timeoutMs) => {
  const { group, artifact } = mavenParts(q.name);
  if (!group || !artifact) return undefined;
  const xml = await text(get, `https://repo1.maven.org/maven2/${group.replace(/\./g, "/")}/${artifact}/maven-metadata.xml`, timeoutMs);
  if (!xml) return undefined;
  const latest = /<release>\s*([^<]+?)\s*<\/release>/.exec(xml)?.[1] ?? /<latest>\s*([^<]+?)\s*<\/latest>/.exec(xml)?.[1];
  const resolved = q.range === undefined ? latest : q.range;
  return { latest, resolved, behind: majorsBehind(latest, resolved) };
};

interface NugetLeaf {
  catalogEntry?: {
    version?: string;
    listed?: boolean;
    deprecation?: { reasons?: string[]; message?: string; alternatePackage?: { id?: string } };
  };
}
interface NugetPage {
  "@id": string;
  lower?: string;
  upper?: string;
  items?: NugetLeaf[];
}

/** A NuGet deprecation as one sentence: its message, else its reasons, and the package to use instead. */
function nugetNotice(d: NonNullable<NonNullable<NugetLeaf["catalogEntry"]>["deprecation"]>): string {
  const reasons = (d.reasons ?? []).map((r) => (r === "CriticalBugs" ? "critical bugs" : r === "Legacy" ? "legacy, no longer maintained" : r.toLowerCase()));
  const base = d.message?.trim() || `Deprecated${reasons.length ? ` (${reasons.join(", ")})` : ""}.`;
  return d.alternatePackage?.id ? `${base} Use ${d.alternatePackage.id} instead.` : base;
}

/**
 * NuGet's registration index: every listed version and its deprecation (reasons, message and the package to use
 * instead). Big packages page their versions out; only the pages holding the latest and the version in use are read.
 */
const nuget: Lookup = async (get, q, timeoutMs) => {
  const id = q.name.toLowerCase();
  const index: { items?: NugetPage[] } | undefined = await json(get, `https://api.nuget.org/v3/registration5-gz-semver2/${encodeURIComponent(id)}/index.json`, timeoutMs);
  const pages = index?.items;
  if (!pages?.length) return undefined;
  const pinned = q.range ? semverRange(q.range, "nuget") : undefined;
  const holds = (p: NugetPage) =>
    pinned !== undefined && p.lower && p.upper && semver.valid(semver.coerce(p.lower)) && semver.lte(semver.coerce(p.lower)!, pinned) && semver.gte(semver.coerce(p.upper)!, pinned);
  const leaves: NugetLeaf[] = [];
  for (const [i, page] of pages.entries()) {
    if (page.items) leaves.push(...page.items);
    else if (i === pages.length - 1 || holds(page)) {
      const full: NugetPage | undefined = await json(get, page["@id"], timeoutMs);
      leaves.push(...(full?.items ?? []));
    }
  }
  const entries = leaves.map((l) => l.catalogEntry).filter((e) => e?.version) as NonNullable<NugetLeaf["catalogEntry"]>[];
  const listed = entries.filter((e) => e.listed !== false);
  const stable = listed.filter((e) => !semver.prerelease(semver.valid(e.version!) ?? "0.0.0-x"));
  const latestEntry = (stable.length ? stable : listed).sort((a, b) => semver.compare(semver.coerce(a.version!)!, semver.coerce(b.version!)!) || (a.version! < b.version! ? -1 : 1)).at(-1);
  const latest = latestEntry?.version;
  const resolved = resolve(q, listed.map((e) => e.version!), latest);
  const inUse = entries.find((e) => e.version!.toLowerCase() === resolved?.toLowerCase());
  const deprecated = inUse?.deprecation ? nugetNotice(inUse.deprecation) : latestEntry?.deprecation ? nugetNotice(latestEntry.deprecation) : undefined;
  return {
    latest,
    resolved,
    deprecated,
    whole: deprecated ? Boolean(latestEntry?.deprecation) : undefined,
    behind: majorsBehind(latest, resolved),
  };
};

/** Packagist: the newest release, and whether the package is abandoned (with the one to use instead). */
const packagist: Lookup = async (get, q, timeoutMs) => {
  type Release = { version?: string; abandoned?: boolean | string };
  const doc: { packages?: Record<string, Release[]> } | undefined = await json(get, `https://repo.packagist.org/p2/${q.name}.json`, timeoutMs);
  const releases = doc?.packages?.[q.name] ?? Object.values(doc?.packages ?? {})[0];
  if (!releases?.length) return undefined;
  // Newest first; the abandoned flag is on the newest, the rest only say what changed from it.
  const abandoned = releases[0]!.abandoned;
  const versions = releases.map((r) => r.version?.replace(/^v(?=\d)/, "")).filter((v): v is string => Boolean(v));
  const latest = versions.find((v) => !semver.prerelease(semver.valid(v) ?? "0.0.0-x")) ?? versions[0];
  const resolved = resolve(q, versions, latest);
  const deprecated = abandoned ? `Abandoned by its maintainers${typeof abandoned === "string" ? `. Use ${abandoned} instead.` : "."}` : undefined;
  return { latest, resolved, deprecated, whole: deprecated ? true : undefined, behind: majorsBehind(latest, resolved) };
};

/** pub.dev: the latest release, whether the package is discontinued (and its replacement), and retracted versions. */
const pub: Lookup = async (get, q, timeoutMs) => {
  const doc: { latest?: { version?: string }; isDiscontinued?: boolean; replacedBy?: string; versions?: { version: string; retracted?: boolean }[] } | undefined = await json(
    get,
    `https://pub.dev/api/packages/${encodeURIComponent(q.name)}`,
    timeoutMs,
  );
  const latest = doc?.latest?.version;
  if (!latest) return undefined;
  const versions = doc.versions ?? [];
  const resolved = resolve(q, versions.filter((v) => !v.retracted).map((v) => v.version), latest) ?? resolve(q, versions.map((v) => v.version), latest);
  const retracted = resolved ? versions.find((v) => v.version === resolved)?.retracted : false;
  const deprecated = doc.isDiscontinued
    ? `Discontinued by its publisher${doc.replacedBy ? `. Use ${doc.replacedBy} instead.` : "."}`
    : retracted
      ? `Version ${resolved} was retracted from pub.dev.`
      : undefined;
  return { latest, resolved, deprecated, whole: deprecated ? Boolean(doc.isDiscontinued) : undefined, behind: majorsBehind(latest, resolved) };
};

/** Hex: the newest stable release, and whether the version in use was retired, with the reason its publisher gave. */
const hex: Lookup = async (get, q, timeoutMs) => {
  const doc: { latest_stable_version?: string; latest_version?: string; releases?: { version: string }[]; retirements?: Record<string, { reason?: string; message?: string }> } | undefined =
    await json(get, `https://hex.pm/api/packages/${encodeURIComponent(q.name)}`, timeoutMs);
  const latest = doc?.latest_stable_version ?? doc?.latest_version;
  if (!doc || !latest) return undefined;
  const retired = doc.retirements ?? {};
  const versions = (doc.releases ?? []).map((r) => r.version);
  const resolved = resolve(q, versions.filter((v) => !retired[v]), latest) ?? resolve(q, versions, latest);
  const retirement = resolved ? retired[resolved] : undefined;
  const deprecated = retirement ? `Version ${resolved} was retired${retirement.message ? `: ${retirement.message}` : retirement.reason ? ` (${retirement.reason})` : "."}` : undefined;
  return { latest, resolved, deprecated, whole: deprecated ? false : undefined, behind: majorsBehind(latest, resolved) };
};

/**
 * A git repository's tags and the commit each points at, from git's own HTTP endpoint: no API, so no rate limit, and
 * any host. An annotated tag's commit is its peeled line (`v4.1.0^{}`).
 */
async function gitTags(get: typeof fetch, repo: string, timeoutMs: number): Promise<Map<string, string>> {
  const res = await get(`https://${repo}.git/info/refs?service=git-upload-pack`, { headers: { "user-agent": `git/2.40 ${USER_AGENT}` }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) return new Map();
  const tags = new Map<string, string>();
  for (const m of (await res.text()).matchAll(/([0-9a-f]{40}) refs\/tags\/([^\s^]+)(\^\{\})?/g)) {
    if (m[3] || !tags.has(m[2]!)) tags.set(m[2]!, m[1]!);
  }
  return tags;
}

/** Release tags (`v4.1.0`, `4.1.0`), each with its version without the `v`, newest first. */
function releaseTags(tags: Map<string, string>): { tag: string; version: string; commit: string }[] {
  return [...tags]
    .flatMap(([tag, commit]) => {
      const version = semver.valid(tag.replace(/^v(?=\d)/, ""));
      return version && !semver.prerelease(version) ? [{ tag, version, commit }] : [];
    })
    .sort((a, b) => semver.rcompare(a.version, b.version));
}

/**
 * The release an action's ref runs: a release tag itself, the newest release on the commit a major or minor tag
 * (`v4`, `v4.1`) or a commit SHA points at, else the newest release in that tag's line. Undefined for a branch.
 */
export function actionRelease(tags: Map<string, string>, ref: string): string | undefined {
  const releases = releaseTags(tags);
  const exact = semver.valid(ref.replace(/^v(?=\d)/, ""));
  if (exact && releases.some((r) => r.version === exact)) return exact;
  const commit = /^[0-9a-f]{40}$/.test(ref) ? ref : tags.get(ref);
  const onCommit = commit && releases.find((r) => r.commit === commit);
  if (onCommit) return onCommit.version;
  const line = /^v?(\d+)(?:\.(\d+))?$/.exec(ref);
  if (!line) return undefined;
  return releases.find((r) => semver.major(r.version) === Number(line[1]) && (line[2] === undefined || semver.minor(r.version) === Number(line[2])))?.version;
}

/**
 * The repo's actions with the release each one's ref runs as `locked` (`actionRelease`), so advisories match it; the
 * ref stays their `range`. One whose tags can't be read, or whose ref is a branch, is left as it is.
 */
export async function withActionReleases(deps: Dependency[], options: RegistryOptions = {}): Promise<Dependency[]> {
  const repos = [...new Set(deps.filter((d) => d.ecosystem === "actions" && !d.locked).map((d) => d.name))];
  if (repos.length === 0) return deps;
  const get = options.fetch ?? fetch;
  const cache = options.cache ?? (options.fetch ? undefined : defaultCache);
  const tags = new Map<string, Map<string, string>>();
  const pending = [...repos];
  const worker = async () => {
    for (let repo = pending.shift(); repo; repo = pending.shift()) {
      try {
        const entries = await cached(cache, `git-tags:github.com/${repo}`, REGISTRY_TTL_MS, async () => [...(await gitTags(get, `github.com/${repo}`, options.timeoutMs ?? 8000))]);
        tags.set(repo, new Map(entries));
      } catch {
        // Unreachable: leave its refs unresolved.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 8, repos.length) }, worker));
  return deps.map((d) => {
    const release = d.ecosystem === "actions" && !d.locked && tags.has(d.name) ? actionRelease(tags.get(d.name)!, d.range) : undefined;
    return release ? { ...d, locked: release } : d;
  });
}

/** The `runs.using` of an action's action.yml (or action.yaml) at `ref`, in `path` when set: `node20`, `composite`, `docker`. */
async function actionRuntime(get: typeof fetch, name: string, ref: string, timeoutMs: number, path = ""): Promise<string | undefined> {
  const dir = path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  for (const file of ["action.yml", "action.yaml"]) {
    const url = `https://raw.githubusercontent.com/${name}/${encodeURIComponent(ref)}/${dir ? `${dir}/` : ""}${file}`;
    const yml = await text(get, url, timeoutMs).catch(() => undefined);
    const using = yml && /^\s+using\s*:\s*["']?([\w.-]+)/m.exec(yml)?.[1];
    if (using) return using.toLowerCase();
  }
  return undefined;
}

/**
 * GitHub Actions: the newest release tag, the release the ref in use runs (`actionRelease`), and the Node.js each
 * of those runs on: the action.yml at the top, or in each subdirectory in use (`github/codeql-action/init`).
 */
const actions: Lookup = async (get, q, timeoutMs) => {
  const tags = await gitTags(get, `github.com/${q.name}`, timeoutMs);
  const releases = releaseTags(tags);
  const latest = releases[0];
  if (!latest) return undefined;
  const resolved = q.range === undefined ? latest.version : actionRelease(tags, q.range);
  const inUse = releases.find((r) => r.version === resolved);
  // Each action in use with its runtime; the first on a retired Node.js is the one reported.
  const paths = q.paths?.length ? q.paths : [""];
  const used = inUse
    ? (await Promise.all(paths.map(async (path) => ({ path, using: await actionRuntime(get, q.name, inUse.tag, timeoutMs, path) })))).filter(
        (u): u is { path: string; using: string } => !!u.using,
      )
    : [];
  const shown = used.find((u) => RETIRED_RUNTIMES[u.using]) ?? used[0];
  let runtime: RegistryInfo["runtime"];
  if (inUse && shown) {
    runtime = { resolved: shown.using, ...(shown.path && { path: shown.path }) };
    // On a retired Node.js: the newest release of each major from this one up, until every action in use runs on a
    // current Node.js there.
    if (RETIRED_RUNTIMES[shown.using]) {
      const newestOf = new Map<number, (typeof releases)[number]>();
      for (const r of releases) if (!newestOf.has(semver.major(r.version))) newestOf.set(semver.major(r.version), r);
      const candidates = [...newestOf].filter(([major, r]) => major >= semver.major(inUse.version) && r.tag !== inUse.tag).sort(([a], [b]) => a - b);
      for (const [, r] of candidates) {
        const next = await Promise.all(used.map((u) => actionRuntime(get, q.name, r.tag, timeoutMs, u.path)));
        if (next.every((n) => n && !RETIRED_RUNTIMES[n])) {
          runtime.fix = { tag: r.tag, using: next[used.indexOf(shown)]! };
          break;
        }
      }
    }
  }
  return { latest: latest.tag, resolved, behind: majorsBehind(latest.version, resolved), ...(runtime && { runtime }) };
};

/** Node.js runtimes an action can't stay on, and why. */
export const RETIRED_RUNTIMES: Record<string, string> = {
  node12: "which GitHub's runners no longer provide: they run the action on a newer Node.js it wasn't written for",
  node16: "which GitHub's runners no longer provide: they run the action on a newer Node.js it wasn't written for",
  node20: "which reached end of life in April 2026",
};

/**
 * A record for an action whose release in use runs on a retired Node.js (`RETIRED_RUNTIMES`): an upgrade to the newest
 * release when that one runs on a current Node.js, otherwise a replacement, since no release of it does.
 */
export function actionRuntimeRecord(dep: Pick<Dependency, "name">, info: RegistryInfo): ChangeRecord | undefined {
  const using = info.runtime?.resolved;
  if (!using || !RETIRED_RUNTIMES[using] || !info.resolved) return undefined;
  const { name } = dep;
  const action = info.runtime?.path ? `${name}/${info.runtime.path}` : name;
  const node = `Node ${using.replace(/^node/, "")}`;
  const fixed = info.runtime?.fix?.tag;
  return {
    id: `runtime-actions-${slug(name)}`,
    provider: ECOSYSTEM.actions.label,
    target: `${name} ${info.resolved}`,
    kind: "deprecated",
    summary: `${action} ${info.resolved} runs on ${node}, ${RETIRED_RUNTIMES[using]}.`,
    migration: fixed
      ? `Upgrade to ${fixed}, the newest release of the first major version that runs on Node ${info.runtime!.fix!.using.replace(/^node/, "")}, and check the inputs its release notes changed.`
      : `No release of it runs on a current Node.js, its newest (${info.latest}) included: replace it with a maintained action that does the same job.`,
    sourceUrl: ECOSYSTEM.actions.releases(name),
    ecosystem: "actions",
    subject: name,
    appliesTo: { package: name, range: info.resolved },
    ...(fixed ? { upgrade: { package: name, to: fixed, ecosystem: "actions" as const } } : { scope: "issue" as const, plan: [`Find a maintained action that does what ${action} does, and swap it in every workflow.`] }),
    matchers: [{ type: "dependency", package: name, range: info.resolved, ecosystem: "actions" }],
    verified: true,
    origin: "registry",
  };
}

/** Swift packages: the newest release tag of the package's repository. SwiftPM has no deprecation flag. */
const swift: Lookup = async (get, q, timeoutMs) => {
  const releases = releaseTags(await gitTags(get, q.name, timeoutMs));
  const latest = releases[0]?.tag;
  if (!latest) return undefined;
  const resolved = resolve(q, releases.map((r) => r.version), releases[0]!.version);
  return { latest, resolved, behind: majorsBehind(releases[0]!.version, resolved) };
};

const LOOKUP: Record<Ecosystem, Lookup> = {
  npm: (get, q, t) => npm(get, q, t),
  pypi: (get, q, t) => pypi(get, q, t),
  go,
  cargo,
  rubygems,
  maven,
  nuget,
  packagist,
  pub,
  hex,
  swift,
  actions,
};

/** Words after "use" that aren't package names: "use the native fetch", "use a newer version". */
const NOT_A_PACKAGE = new Set(["the", "a", "an", "it", "this", "that", "our", "your", "native", "version", "latest", "v", "node", "instead"]);

/** The package a deprecation notice points to, e.g. "Use @aws-sdk/client-s3 instead" → @aws-sdk/client-s3. */
export function replacementIn(notice: string): string | undefined {
  const m =
    /\b(?:use|switch to|replaced by|moved to|renamed to|migrate to|in favou?r of|superseded by)\s+(?:the\s+)?[`'"“]?(@?[a-z0-9][\w.-]*(?:\/[\w.-]*[a-z0-9])?)/i.exec(
      notice,
    );
  const name = m?.[1]?.replace(/[.,]$/, "");
  if (!name || NOT_A_PACKAGE.has(name.toLowerCase()) || /^v?\d/.test(name) || name.includes("://")) return undefined;
  return name;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A change record made from a publisher's deprecation notice, so it can be reported and fixed like a reviewed one. */
export function registryRecord(dep: Pick<Dependency, "name" | "ecosystem">, info: RegistryInfo): ChangeRecord | undefined {
  if (!info.deprecated) return undefined;
  const { name, ecosystem } = dep;
  const whole = info.whole || !info.latest || info.latest === info.resolved;
  const registry = ECOSYSTEM[ecosystem];
  const suggested = whole ? replacementIn(info.deprecated) : undefined;
  return {
    id: `registry-${ecosystem}-${slug(name)}`,
    provider: registry.label,
    target: whole ? name : `${name}@${info.resolved}`,
    kind: "deprecated",
    summary: `${whole ? `The ${name} package` : `${name} ${info.resolved}`} is deprecated by its publisher: “${info.deprecated.trim()}”`,
    migration: whole
      ? suggested
        ? `Move to ${suggested}, as the publisher's notice says.`
        : "Replace it with a maintained package, following the publisher's notice."
      : `Upgrade to ${info.latest}, the current release, which isn't deprecated.`,
    sourceUrl: registry.page(name, whole ? undefined : info.resolved),
    ecosystem,
    subject: name,
    // An upgrade is written as a range packageSwap reads as "upgrade", a whole-package swap as "*".
    ...(whole
      ? { replacement: suggested }
      : { appliesTo: { package: name, range: info.resolved! }, replacement: info.latest }),
    matchers: [{ type: "dependency", package: name, range: whole ? "*" : info.resolved!, ecosystem }],
    verified: true,
    origin: "registry",
  };
}
