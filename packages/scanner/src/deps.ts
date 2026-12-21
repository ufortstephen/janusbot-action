import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import semver from "semver";
import { lockedVersions, transitivePackages, walk, type InstalledPackage } from "./lockfiles.ts";
import { isWorkflow } from "./files.ts";
import { cargoToml, composerJson, gemfile, goMod, gradle, mixExs, msbuildProject, packageSwift, pomXml, pubspec, versionCatalog, workflowUses } from "./manifests.ts";
import type { Dependency, Ecosystem, Usage } from "./types.ts";

const SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

/**
 * Dependencies declared in each manifest: package.json, requirements*.txt, pyproject.toml, go.mod, Cargo.toml,
 * Gemfile, pom.xml, build.gradle(.kts), Gradle version catalogs, .NET project files, composer.json, pubspec.yaml,
 * mix.exs, Package.swift, the actions GitHub Actions workflows use, and libraries that HTML and CSS files load from a
 * CDN. Where a lockfile (package-lock.json, pnpm-lock.yaml, yarn.lock, poetry.lock, uv.lock, Pipfile.lock,
 * Cargo.lock, Gemfile.lock, packages.lock.json, composer.lock, pubspec.lock, mix.lock, Package.resolved) says which
 * version is installed, `range` is that version and `declared` the original.
 */
export async function readDependencies(root: string, manifests: string[]): Promise<Dependency[]> {
  const deps: Dependency[] = [];
  for (const manifest of manifests) {
    let text: string;
    try {
      text = await readFile(join(root, manifest), "utf8");
    } catch {
      continue;
    }
    const name = posix.basename(manifest);
    if (name === "package.json") deps.push(...(await withLocked(root, manifest, "npm", npmManifest(manifest, text))));
    else if (name === "pyproject.toml") deps.push(...(await withLocked(root, manifest, "pypi", pyproject(manifest, text))));
    else if (name.endsWith(".txt")) deps.push(...(await withLocked(root, manifest, "pypi", requirements(manifest, text))));
    // Indirect requires are what the modules the repo uses need: read with the packages they pull in.
    else if (name === "go.mod") deps.push(...goMod(manifest, text).filter((d) => !d.via));
    else if (name === "Cargo.toml") deps.push(...(await withLocked(root, manifest, "cargo", cargoToml(manifest, text))));
    else if (name === "Gemfile") deps.push(...(await withLocked(root, manifest, "rubygems", gemfile(manifest, text))));
    else if (name === "pom.xml") deps.push(...pomXml(manifest, text));
    else if (name.startsWith("build.gradle")) deps.push(...(await withLocked(root, manifest, "maven", gradle(manifest, text))));
    else if (name.endsWith(".versions.toml")) deps.push(...(await withLocked(root, manifest, "maven", versionCatalog(manifest, text))));
    else if (/\.(cs|fs|vb)proj$/.test(name)) deps.push(...(await withLocked(root, manifest, "nuget", msbuildProject(manifest, text))));
    else if (name === "composer.json") deps.push(...(await withLocked(root, manifest, "packagist", composerJson(manifest, text))));
    else if (name === "pubspec.yaml") deps.push(...(await withLocked(root, manifest, "pub", pubspec(manifest, text))));
    else if (name === "mix.exs") deps.push(...(await withLocked(root, manifest, "hex", mixExs(manifest, text))));
    else if (name === "Package.swift") deps.push(...(await withLocked(root, manifest, "swift", packageSwift(manifest, text))));
    else if (isWorkflow(manifest)) deps.push(...workflowUses(manifest, text));
    else deps.push(...cdnLinks(manifest, text));
  }
  return withoutCatalogTwins(deps);
}

/**
 * Packages the repo installs only because other packages need them, each pointing at its lockfile entry with `via`
 * set: read for security advisories, which Dependabot reports on them too. From npm's, pnpm's and yarn's lockfiles,
 * and poetry.lock, uv.lock, Cargo.lock, Gemfile.lock, packages.lock.json, composer.lock and mix.lock from the packages each manifest declares
 * (`dependencies`). One per registry, name and version across the repo's manifests.
 */
export async function readTransitive(root: string, manifests: string[], dependencies: Dependency[] = []): Promise<Dependency[]> {
  const out = new Map<string, Dependency>();
  for (const manifest of manifests) {
    const ecosystem = manifestEcosystem(posix.basename(manifest));
    if (!ecosystem) continue;
    if (ecosystem === "pypi" && posix.basename(manifest).endsWith(".txt")) {
      const text = await readFile(join(root, manifest), "utf8").catch(() => "");
      if (COMPILED.test(text)) {
        const dev = DEV_REQUIREMENTS.test(posix.basename(manifest));
        for (const p of compiledTree(manifest, text)) {
          const key = `pypi:${p.name}@${p.version}`;
          const seen = out.get(key);
          if (!seen) out.set(key, { name: p.name, range: `==${p.version}`, locked: p.version, ecosystem, manifest, ...(p.line && { line: p.line }), via: p.via, ...(dev && { dev }) });
          else if (seen.dev && !dev) delete seen.dev;
        }
        continue;
      }
    }
    if (ecosystem === "go") {
      // go.mod lists every module the build needs, the indirect ones marked, but not which module needs them.
      const text = await readFile(join(root, manifest), "utf8").catch(() => "");
      for (const d of goMod(manifest, text).filter((x) => x.via)) {
        const key = `go:${d.name}@${d.range}`;
        if (!out.has(key)) out.set(key, { ...d, locked: d.range.replace(/^v/, "") });
      }
      continue;
    }
    const own = dependencies.filter((d) => d.manifest === manifest && !d.source);
    const declared = own.map((d) => d.name);
    // Dev only when every place the manifest declares it is (a package can be in both sections).
    const dev = declared.filter((n) => own.filter((d) => d.name === n).every((d) => d.dev));
    const tree = await transitivePackages(root, manifest, ecosystem, declared, dev);
    for (const p of tree?.packages ?? []) {
      const key = `${ecosystem}:${p.name}@${p.version}`;
      const seen = out.get(key);
      if (!seen) out.set(key, { name: p.name, range: p.version, locked: p.version, ecosystem, manifest: tree!.lockfile, ...(p.line && { line: p.line }), via: p.via, ...(p.dev && { dev: true }) });
      // Another manifest needs it at runtime.
      else if (seen.dev && !p.dev) delete seen.dev;
    }
  }
  return [...out.values()];
}

/** The registry a manifest's lockfile installs from, for the manifests whose lockfiles say what needs what. */
function manifestEcosystem(name: string): Ecosystem | undefined {
  if (name === "package.json") return "npm";
  if (name === "pyproject.toml" || /^requirements.*\.txt$/.test(name)) return "pypi";
  if (name === "Cargo.toml") return "cargo";
  if (name === "Gemfile") return "rubygems";
  if (/\.(cs|fs|vb)proj$/.test(name)) return "nuget";
  if (name === "composer.json") return "packagist";
  if (name === "mix.exs") return "hex";
  if (name === "pubspec.yaml") return "pub";
  if (name === "Package.swift") return "swift";
  if (name === "go.mod") return "go";
  if (name.startsWith("build.gradle")) return "maven";
  return undefined;
}

/** The Gradle project a build file or version catalog belongs to: a catalog sits in its project's `gradle/` folder. */
const gradleProject = (manifest: string) => {
  const dir = posix.dirname(manifest);
  const project = manifest.endsWith(".versions.toml") && posix.basename(dir) === "gradle" ? posix.dirname(dir) : dir;
  return project === "." ? "" : project;
};
const isGradle = (d: Dependency) => d.ecosystem === "maven" && (posix.basename(d.manifest).startsWith("build.gradle") || d.manifest.endsWith(".versions.toml"));

/**
 * One dependency, not two, when a build file writes out the same library at the same version as the version catalog
 * of its project (or a parent project, whose catalog its modules share). The catalog's entry stays: it's the line an
 * upgrade changes. At different versions both stay, since each is a line to change.
 */
export function withoutCatalogTwins(deps: Dependency[]): Dependency[] {
  const catalog = deps.filter((d) => isGradle(d) && d.manifest.endsWith(".versions.toml"));
  if (catalog.length === 0) return deps;
  const within = (dir: string, project: string) => project === "" || dir === project || dir.startsWith(`${project}/`);
  return deps.filter(
    (d) =>
      !isGradle(d) ||
      d.manifest.endsWith(".versions.toml") ||
      !catalog.some((c) => c.name === d.name && c.range === d.range && within(gradleProject(d.manifest), gradleProject(c.manifest))),
  );
}

/** Swaps each declared range for the version the nearest lockfile installs, keeping the original as `declared`. */
async function withLocked(root: string, manifest: string, ecosystem: Ecosystem, deps: Dependency[]): Promise<Dependency[]> {
  if (deps.length === 0) return deps;
  const locked = await lockedVersions(root, manifest, ecosystem);
  if (!locked) return deps;
  return deps.map((d) => {
    const version = d.source === "engines" ? undefined : locked(d.name, d.range);
    if (!version) return d;
    // PyPI ranges are read as specifiers, so an exact install is `==x`; Cargo reads a bare version as `^x`.
    const range = ecosystem === "pypi" ? `==${version}` : ecosystem === "cargo" ? `=${version}` : version;
    return { ...d, range, locked: version, declared: d.range };
  });
}

function npmManifest(manifest: string, text: string): Dependency[] {
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(text);
  } catch {
    return [];
  }
  const deps: Dependency[] = [];
  for (const section of SECTIONS) {
    const entries = pkg[section];
    if (!entries || typeof entries !== "object") continue;
    for (const [name, range] of Object.entries(entries as Record<string, string>)) {
      deps.push({ name, range, ecosystem: "npm", manifest, ...(section === "devDependencies" && { dev: true }) });
    }
  }
  // The Node.js versions it says it supports, so end-of-life records can match `node`.
  const engines = pkg.engines as Record<string, unknown> | undefined;
  if (typeof engines?.node === "string") deps.push({ name: "node", range: engines.node, ecosystem: "npm", manifest, source: "engines" });
  return deps;
}

/** PyPI names are case-insensitive and treat `_`, `.` and `-` alike. */
export const pypiName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

/** `requests[socks]>=2.31 ; python_version > "3.8"` → requests, `>=2.31`. */
const PEP508 = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*([^;#]*)/;

function requirement(spec: string, manifest: string, line: number): Dependency | undefined {
  const m = PEP508.exec(spec.trim());
  if (!m?.[1]) return undefined;
  const range = (m[2] ?? "").replace(/\s+/g, "") || "*";
  return { name: pypiName(m[1]), range, ecosystem: "pypi", manifest, line };
}

/** requirements-dev.txt, requirements_test.txt and the like: installed for development, CI or docs only. */
const DEV_REQUIREMENTS = /^requirements[-_.](?:\w+[-_.])*(?:dev|develop|development|test|tests|testing|lint|docs?|ci)\b/i;

/** A pip-compile (or `uv pip compile`) output: every installed package pinned, each with `# via` what needs it. */
const COMPILED = /^\s*#\s+via\b/m;

/**
 * A compiled requirements file's packages, each with what needs it: other packages, or the input file (`-r
 * requirements.in`), which makes it a declared one. Undefined for a hand-written file.
 */
function compiledRequirements(manifest: string, text: string): (Dependency & { parents: string[]; root: boolean })[] | undefined {
  if (!COMPILED.test(text)) return undefined;
  const out: (Dependency & { parents: string[]; root: boolean })[] = [];
  let current: (typeof out)[number] | undefined;
  let inVia = false;
  text.split("\n").forEach((raw, i) => {
    const comment = /^\s+#\s*(.*)$/.exec(raw);
    if (comment && current) {
      const body = comment[1]!.trim();
      const via = /^via\b\s*(.*)$/.exec(body);
      if (via) inVia = true;
      const parent = via ? via[1]!.trim() : inVia ? body : "";
      if (!parent) return;
      if (/^-[rc]\b|\.(in|txt|toml)$|^pyproject\.toml|^setup\.(py|cfg)/.test(parent)) current.root = true;
      else current.parents.push(pypiName(parent.replace(/\s*\(.*$/, "")));
      return;
    }
    if (/^\s/.test(raw) || raw.trim().startsWith("#")) return;
    inVia = false;
    const line = raw.replace(/\s+#.*$/, "").replace(/\s*\\$/, "").trim();
    if (!line || line.startsWith("-") || /^[a-z+]+:\/\/|^[./]/i.test(line) || line.includes(" @ ")) return void (current = undefined);
    const dep = requirement(line, manifest, i + 1);
    current = dep ? { ...dep, parents: [], root: false } : undefined;
    if (current) out.push(current);
  });
  // An entry with no `# via` at all was written by hand.
  for (const d of out) if (d.parents.length === 0) d.root = true;
  return out;
}

/** What a compiled requirements file installs only for other packages, by the shortest chain from a declared one. */
function compiledTree(manifest: string, text: string): InstalledPackage[] {
  const entries = compiledRequirements(manifest, text) ?? [];
  const byName = new Map(entries.map((e) => [e.name, e]));
  const children = new Map<string, string[]>();
  for (const e of entries) for (const p of e.parents) children.set(p, [...(children.get(p) ?? []), e.name]);
  const version = (e: Dependency) => /^===?(.+)$/.exec(e.range)?.[1];
  return walk(
    entries.filter((e) => e.root).map((e) => e.name),
    (name) => children.get(name) ?? [],
    (name) => {
      const e = byName.get(name);
      return e && { name, version: version(e), line: e.line };
    },
  );
}

function requirements(manifest: string, text: string): Dependency[] {
  const compiled = compiledRequirements(manifest, text);
  if (compiled) {
    const dev = DEV_REQUIREMENTS.test(posix.basename(manifest));
    return compiled
      .filter((d) => d.root)
      .map((d): Dependency => ({ name: d.name, range: d.range, ecosystem: d.ecosystem, manifest: d.manifest, line: d.line, ...(dev && { dev }) }));
  }
  const deps: Dependency[] = [];
  const dev = DEV_REQUIREMENTS.test(posix.basename(manifest));
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    // Options (-r, -e, --index-url) and direct URLs or paths aren't registry packages.
    if (!line || line.startsWith("-") || /^[a-z+]+:\/\/|^[./]/i.test(line) || line.includes(" @ ")) return;
    const dep = requirement(line, manifest, i + 1);
    if (dep) deps.push(dev ? { ...dep, dev } : dep);
  });
  return deps;
}

/**
 * PEP 621 `[project] dependencies = [...]` and Poetry's `[tool.poetry.*dependencies]` tables. PEP 735's
 * `[dependency-groups]`, Poetry's dev-dependencies and its groups other than main are for development.
 */
function pyproject(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  let table = "";
  let inArray = false;
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const header = /^\[+([^\]]+)\]+$/.exec(line);
    if (header?.[1]) {
      table = header[1].trim();
      inArray = false;
      return;
    }
    if (table === "project" || table === "project.optional-dependencies" || table === "dependency-groups") {
      if (/^[\w-]+\s*=\s*\[/.test(line)) {
        const key = line.split("=")[0]!.trim();
        inArray = table !== "project" || key === "dependencies";
      }
      if (!inArray) return;
      for (const m of line.matchAll(/["']([^"']+)["']/g)) {
        const dep = m[1] && requirement(m[1], manifest, i + 1);
        if (dep) deps.push(table === "dependency-groups" ? { ...dep, dev: true } : dep);
      }
      if (line.includes("]")) inArray = false;
    } else if (/^tool\.poetry(\.group\.[\w-]+)?\.(dev-)?dependencies$/.test(table)) {
      const m = /^([A-Za-z0-9][\w.-]*)\s*=\s*(.+)$/.exec(line);
      if (!m?.[1] || m[1] === "python") return;
      const version = /^["']([^"']*)["']/.exec(m[2]!)?.[1] ?? /version\s*=\s*["']([^"']*)["']/.exec(m[2]!)?.[1];
      // Path and git dependencies have no version and aren't on PyPI.
      const dev = table.endsWith("dev-dependencies") || (table.includes(".group.") && !table.includes(".group.main."));
      if (version !== undefined) deps.push({ name: pypiName(m[1]), range: version || "*", ecosystem: "pypi", manifest, line: i + 1, ...(dev && { dev }) });
    }
  });
  return deps;
}

/** CDN URLs that name an npm package and its version. Ranges and tags (`@3`, `@latest`) are kept as written. */
const CDNS: [RegExp, (m: RegExpExecArray) => [string, string] | undefined][] = [
  [/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com|esm\.sh)\/((?:@[\w.-]+\/)?[\w.-]+)@([\w.^~<>=-]+)/g, (m) => [m[1]!, m[2]!]],
  [/cdnjs\.cloudflare\.com\/ajax\/libs\/([\w.-]+)\/(\d[\w.-]*)\//g, (m) => [m[1]!, m[2]!]],
  [/ajax\.googleapis\.com\/ajax\/libs\/([\w.-]+)\/(\d[\w.-]*)\//g, (m) => [m[1] === "angularjs" ? "angular" : m[1]!, m[2]!]],
  [/code\.jquery\.com\/jquery-(\d+\.\d+\.\d+)/g, (m) => ["jquery", m[1]!]],
  [/code\.jquery\.com\/ui\/(\d+\.\d+\.\d+)\//g, (m) => ["jquery-ui", m[1]!]],
  [/(?:stackpath|maxcdn|netdna)\.bootstrapcdn\.com\/(bootstrap|font-awesome)\/(\d[\w.-]*)\//g, (m) => [m[1]!, m[2]!]],
];

function cdnLinks(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  const seen = new Set<string>();
  text.split("\n").forEach((line, i) => {
    if (!line.includes("//")) return;
    for (const [re, read] of CDNS) {
      for (const m of line.matchAll(re)) {
        const hit = read(m as RegExpExecArray);
        // The same library is often linked twice (css and js); one entry per file is enough.
        if (!hit || seen.has(hit[0])) continue;
        seen.add(hit[0]);
        deps.push({ name: hit[0], range: hit[1], ecosystem: "npm", manifest, line: i + 1, source: "cdn" });
      }
    }
  });
  return deps;
}

/** `1.4` → `1.4.0`. Drops epochs, local versions and pre/post/dev suffixes, which only matter between neighbours. */
function pypiVersion(v: string): [number, number, number] | undefined {
  const m = /^(?:\d+!)?(\d+(?:\.\d+)*)/.exec(v);
  if (!m?.[1]) return undefined;
  const [major = 0, minor = 0, patch = 0] = m[1].split(".").map(Number);
  return [major, minor, patch];
}

const v3 = (p: [number, number, number]) => p.join(".");

/**
 * A PEP 440 specifier (`>=1.2,<2`, `~=1.4.2`, `==1.*`) or a Poetry constraint (`^1.2`) as a semver range, or
 * undefined when it isn't a version (a URL, a path). `!=` clauses are dropped: they never make a range overlap less.
 */
export function pypiRange(spec: string): string | undefined {
  const s = spec.replace(/\s+/g, "");
  if (s === "" || s === "*") return "*";
  if (/^[\^~]\d/.test(s)) return semver.validRange(s) ?? undefined;
  const parts: string[] = [];
  for (const clause of s.split(",")) {
    const m = /^(~=|===|==|!=|<=|>=|<|>)?(.+)$/.exec(clause);
    if (!m?.[2]) return undefined;
    const op = m[1] ?? "==";
    if (op === "!=") continue;
    const wildcard = m[2].endsWith(".*");
    const v = pypiVersion(m[2]);
    if (!v) return undefined;
    const depth = m[2].replace(/\.\*$/, "").split(".").length;
    if (op === "~=" || ((op === "==" || op === "===") && wildcard)) {
      // `~=1.4.2` keeps the 1.4 series, `~=1.4` the 1.x series; `==1.4.*` is the 1.4 series.
      const keep = op === "~=" ? Math.max(depth - 1, 1) : depth;
      const upper: [number, number, number] = keep === 1 ? [v[0] + 1, 0, 0] : [v[0], v[1] + 1, 0];
      parts.push(`>=${v3(v)}`, `<${v3(upper)}-0`);
    } else parts.push(`${op === "==" || op === "===" ? "" : op}${v3(v)}`);
  }
  const range = parts.join(" ") || "*";
  return semver.validRange(range) ? range : undefined;
}

/** `v1.2.3`, `1.2`, `5.3.29.RELEASE` → the nearest semver release, or undefined when it doesn't start with a number. */
const loose = (v: string) => semver.valid(v.trim()) ?? semver.coerce(v.trim())?.version;

/** RubyGems' and Mix's `~> 1.2, >= 1.2.3` as a semver range, through PEP 440, whose `~=` is the same window. */
function pessimisticRange(s: string): string | undefined {
  const spec440 = s
    .split(",")
    .map((c) => c.trim().replace(/^~>\s*/, "~=").replace(/^==?\s*/, "==").replace(/^(!=|>=|<=|>|<)\s*/, "$1"))
    .map((c) => (/^\d/.test(c) ? `==${c}` : c))
    .join(",");
  return pypiRange(spec440);
}

/**
 * A declared version as a semver range, for the registries whose ranges aren't npm's. Cargo reads a bare `1.2` as
 * `^1.2`; RubyGems' and Mix's `~> 1.2` are PEP 440's `~=` (Mix joins clauses with `and` and `or`); Composer's `~1.2`
 * is that too, its `,` an and and `|` an or; pub's and Package.swift's (as read) are npm's; go.mod, Maven and NuGet
 * versions are exact. Undefined when it isn't a version.
 */
export function semverRange(spec: string, ecosystem: Ecosystem): string | undefined {
  const s = spec.trim();
  if (s === "" || s === "*") return "*";
  if (ecosystem === "hex") {
    const parts = s.split(/\s+or\s+/).map((p) => pessimisticRange(p.replace(/\s+and\s+/g, ",")));
    return parts.every(Boolean) ? (semver.validRange(parts.join(" || ")) ?? undefined) : undefined;
  }
  if (ecosystem === "packagist") {
    const parts = s
      .replace(/@\w+/g, "")
      .split(/\s*\|\|?\s*/)
      .map((p) =>
        p
          .split(/\s*,\s*|\s+(?=[<>=!~^\d])/)
          .map((c) => c.trim().replace(/^v(?=\d)/, "").replace(/^~(?=\d)/, "~>"))
          .map((c) => (c.startsWith("~>") ? pessimisticRange(c) : c))
          .join(" "),
      );
    return parts.some((p) => !p || p.includes("undefined")) ? undefined : (semver.validRange(parts.join(" || ")) ?? undefined);
  }
  if (ecosystem === "pub" || ecosystem === "swift") return semver.validRange(s === "any" ? "*" : s) ?? undefined;
  // An action's ref: a major or minor tag moves along its line (`v4` is any 4.x), a full one is exact, a commit isn't a range.
  if (ecosystem === "actions") {
    const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(s);
    if (!m) return undefined;
    return m[3] !== undefined ? `${m[1]}.${m[2]}.${m[3]}` : m[2] !== undefined ? `~${m[1]}.${m[2]}.0` : `^${m[1]}.0.0`;
  }
  if (ecosystem === "cargo") {
    const range = s
      .split(",")
      .map((c) => c.trim())
      .map((c) => (/^\d/.test(c) ? `^${c}` : c))
      .join(" ");
    return semver.validRange(range) ?? undefined;
  }
  if (ecosystem === "rubygems") return pessimisticRange(s);
  if (ecosystem === "pypi") return pypiRange(s);
  if (ecosystem === "npm") return semver.validRange(s) ?? undefined;
  return loose(s);
}

/**
 * True if a declared version could fall inside `target`, a semver range. Ranges that aren't versions (workspace:,
 * git URLs, "latest", direct references) never match. Other registries' specifiers are read as their nearest semver
 * range.
 */
export function rangeOverlaps(declared: string, target: string, ecosystem: Ecosystem = "npm"): boolean {
  if (ecosystem !== "npm" && ecosystem !== "pypi") {
    if (target === "*") return true;
    const range = semverRange(declared, ecosystem);
    // Registry records target the exact version the registry resolved, which may not be semver (`5.3.29.RELEASE`).
    if (!semver.validRange(target)) return declared.trim().replace(/^v/, "") === target.replace(/^v/, "");
    return range !== undefined && semver.intersects(range, target, { includePrerelease: true });
  }
  if (ecosystem === "pypi") {
    if (target === "*") return true;
    // Registry records target the exact version PyPI resolved, which may not be semver (`2.0rc1`).
    if (!semver.validRange(target)) return /^===?([^,]+)$/.exec(declared)?.[1] === target;
    const range = pypiRange(declared);
    return range !== undefined && semver.intersects(range, target, { includePrerelease: true });
  }
  if (!semver.validRange(declared)) return false;
  return semver.intersects(declared, target, { includePrerelease: true });
}

export function dependenciesInRange(deps: Dependency[], name: string, range: string, ecosystem: Ecosystem = "npm"): Dependency[] {
  // An action's ref is matched by the release it was resolved to when the scan resolved it (a commit only that way).
  const declared = (d: Dependency) => (d.ecosystem === "actions" && d.locked ? d.locked : d.range);
  return deps.filter((d) => d.ecosystem === ecosystem && d.name === name && rangeOverlaps(declared(d), range, ecosystem));
}

/**
 * The lowest version a declared range allows (`^4.17.0` → 4.17.0), for a dependency no lockfile pins: a fresh install
 * may resolve to it. Undefined for a range with no real lower bound (`*`, `>=0`), which would match every advisory.
 */
export function floorVersion(d: Dependency): string | undefined {
  if (d.locked || d.source) return undefined;
  const range =
    d.ecosystem === "npm"
      ? d.range
      : d.ecosystem === "pypi"
        ? pypiRange(d.range)
        : ["cargo", "rubygems", "packagist", "pub", "hex", "swift"].includes(d.ecosystem)
          ? semverRange(d.range, d.ecosystem)
          : undefined;
  if (!range || !semver.validRange(range)) return undefined;
  const floor = semver.minVersion(range)?.version;
  return floor && floor !== "0.0.0" ? floor : undefined;
}

/** Points at the line that declares the dependency. */
export async function dependencyUsage(root: string, dep: Dependency): Promise<Usage> {
  const lines = (await readFile(join(root, dep.manifest), "utf8")).split("\n");
  const index = dep.line ? dep.line - 1 : lines.findIndex((l) => l.includes(`"${dep.name}"`));
  const text = lines[index] ?? "";
  return {
    file: dep.manifest,
    line: index + 1,
    column: Math.max(0, text.indexOf(dep.line ? dep.name : `"${dep.name}"`)),
    snippet: (text || `"${dep.name}": "${dep.range}"`).trim(),
  };
}
