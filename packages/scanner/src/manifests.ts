import { swiftKey } from "./lockfiles.ts";
import type { Dependency } from "./types.ts";

/*
 * Manifests beyond npm and Python: go.mod, Cargo.toml, Gemfile, pom.xml, build.gradle(.kts), Gradle version catalogs,
 * .NET project files, composer.json, pubspec.yaml, mix.exs, Package.swift and GitHub Actions workflows. Each reads the versions written out literally, or defined in the same file: a pom's own
 * `<properties>`, a build file's `val x = "1.2"`, a catalog's `[versions]`. Anything else (`$(Version)`, a parent pom's
 * property) is left out, since it'd need the whole build to resolve.
 */

const unquote = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, "$2");
/** A version that comes from somewhere else in the build. */
const interpolated = (v: string) => /[$@{}]/.test(v);

/**
 * go.mod: `require path v1.2.3`, alone or in a `require ( … )` block. `replace` and `exclude` aren't dependencies. One
 * marked `// indirect` is only there because another module needs it, which go.mod doesn't name (`via: []`).
 */
export function goMod(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  let block = false;
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\/\/.*$/, "").trim();
    const indirect = /\/\/\s*indirect\b/.test(raw);
    const add = (spec: string) => {
      const m = /^(\S+)\s+(v\S+)$/.exec(spec.trim());
      if (m) deps.push({ name: unquote(m[1]!), range: m[2]!, ecosystem: "go", manifest, line: i + 1, ...(indirect && { via: [] }) });
    };
    if (!line) return;
    if (block) {
      if (line === ")") block = false;
      else add(line);
    } else if (/^require\s*\($/.test(line)) block = true;
    else if (line.startsWith("require ")) add(line.slice("require ".length));
  });
  return deps;
}

const CARGO_TABLE = /^(?:workspace\.|target\.[^\]]+?\.)?(?:dev-|build-)?dependencies$/;

/**
 * Cargo.toml: `[dependencies]` and its dev, build, target and workspace kinds, each `name = "1.2"` or
 * `name = { version = "1.2", package = "real-name" }`, plus `[dependencies.name]` tables. Path and git crates have
 * no version and aren't on crates.io.
 */
export function cargoToml(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  let table = "";
  // A `[dependencies.name]` table being read: its crate, where it starts, and what it says.
  let own: { name: string; line: number; version?: string; package?: string; dev: boolean } | undefined;
  const flush = () => {
    if (own?.version && !interpolated(own.version))
      deps.push({ name: own.package ?? own.name, range: own.version, ecosystem: "cargo", manifest, line: own.line, ...(own.dev && { dev: true }) });
    own = undefined;
  };
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      flush();
      table = header[1]!.trim().replace(/\s+/g, "");
      const dotted = /^(.*dependencies)\.([\w-]+)$/.exec(table);
      if (dotted && CARGO_TABLE.test(dotted[1]!)) own = { name: dotted[2]!, line: i + 1, dev: dotted[1]!.endsWith("dev-dependencies") };
      return;
    }
    if (own) {
      const m = /^(version|package)\s*=\s*["']([^"']+)["']/.exec(line);
      if (m) own[m[1] as "version" | "package"] = m[2]!;
      return;
    }
    if (!CARGO_TABLE.test(table)) return;
    const m = /^([\w-]+)\s*=\s*(.+)$/.exec(line);
    if (!m) return;
    const value = m[2]!.trim();
    const version = /^["']([^"']+)["']/.exec(value)?.[1] ?? /\bversion\s*=\s*["']([^"']+)["']/.exec(value)?.[1];
    const renamed = /\bpackage\s*=\s*["']([^"']+)["']/.exec(value)?.[1];
    if (version && !interpolated(version))
      deps.push({ name: renamed ?? m[1]!, range: version, ecosystem: "cargo", manifest, line: i + 1, ...(table.endsWith("dev-dependencies") && { dev: true }) });
  });
  flush();
  return deps;
}

/** Bundler groups only used in development and tests. */
const DEV_GROUPS = new Set(["development", "test", "dev", "ci", "lint", "rubocop"]);
const groupsIn = (s: string) => [...s.matchAll(/:(\w+)|["'](\w+)["']/g)].map((m) => m[1] ?? m[2]!);

/**
 * Gemfile: `gem "rails", "~> 7.1", ">= 7.1.2"`. Git and path gems aren't on RubyGems. A gem only in development and
 * test groups (`group :development, :test do`, or `group: :test`) is for development.
 */
export function gemfile(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  // The groups of each `group … do` block the line is in, innermost last.
  const blocks: (string[] | undefined)[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const opened = /^group\s*\(?([^)]*?)\)?\s+do\b/.exec(line);
    if (opened) return void blocks.push(groupsIn(opened[1]!));
    // Any other block (`platforms … do`, `source … do`) closes with an `end` too.
    if (/\bdo(\s*\|[^|]*\|)?$/.test(line) || /^(if|unless|case|begin|while)\b/.test(line)) return void blocks.push(undefined);
    if (line === "end") return void blocks.pop();
    const m = /^gem\s*\(?\s*(['"])([^'"]+)\1(.*)$/.exec(line);
    if (!m) return;
    const rest = m[3]!;
    const inline = /\bgroups?\s*:\s*(\[[^\]]*\]|:\w+|["']\w+["'])|:groups?\s*=>\s*(\[[^\]]*\]|:\w+)/.exec(rest);
    const groups = inline ? groupsIn(inline[1] ?? inline[2]!) : blocks.findLast((b) => b !== undefined);
    const dev = Boolean(groups?.length && groups.every((g) => DEV_GROUPS.has(g)));
    if (/\b(git|github|path|gitlab|bitbucket)\s*:|:(git|github|path)\s*=>/.test(rest)) return;
    // The version arguments come before the first option (`require: false`, `group: :test`).
    const versions: string[] = [];
    for (const arg of rest.split(",").slice(1)) {
      const v = /^\s*(['"])([^'"]+)\1\s*\)?\s*$/.exec(arg);
      if (!v) break;
      versions.push(v[2]!.trim());
    }
    deps.push({ name: m[2]!, range: versions.join(", ") || "*", ecosystem: "rubygems", manifest, line: i + 1, ...(dev && { dev }) });
  });
  return deps;
}

/** `${name}` in `value` replaced from `vars`; undefined when one isn't there, or the result isn't literal. */
function resolve(value: string, vars: Map<string, string>): string | undefined {
  let unknown = false;
  const out = value.replace(/\$\{([\w.-]+)\}|\$([A-Za-z_]\w*)/g, (_, braced: string | undefined, bare: string | undefined) => {
    const v = vars.get((braced ?? bare)!);
    if (v === undefined) unknown = true;
    return v ?? "";
  });
  return unknown || interpolated(out) ? undefined : out;
}

/**
 * pom.xml: each `<dependency>` with a version, written out or from the pom's own `<properties>`, `${project.version}`
 * or `${project.parent.version}`. `<dependencyManagement>` entries count too; a dependency listed in both is read once,
 * with its own version, else the managed one. Versions only a parent or imported BOM knows are left out. The parent
 * pom counts as a dependency too: for most Spring Boot projects, `spring-boot-starter-parent` is what sets the version.
 */
export function pomXml(manifest: string, text: string): Dependency[] {
  const lineAt = (index: number) => text.slice(0, index).split("\n").length;
  const tagIn = (body: string, name: string) => new RegExp(`<${name}>\\s*([^<]+?)\\s*</${name}>`).exec(body)?.[1];
  // Properties, and the project's and parent's versions, from outside any dependency.
  const outside = text.replace(/<dependencies>[\s\S]*?<\/dependencies>/g, "").replace(/<build>[\s\S]*?<\/build>/g, "");
  const vars = new Map<string, string>();
  const props = /<properties>([\s\S]*?)<\/properties>/.exec(outside)?.[1] ?? "";
  for (const m of props.matchAll(/<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g)) vars.set(m[1]!, m[2]!);
  const parent = /<parent>([\s\S]*?)<\/parent>/.exec(outside)?.[1];
  const parentVersion = parent && tagIn(parent, "version");
  if (parentVersion) vars.set("project.parent.version", parentVersion);
  const own = tagIn(outside.replace(/<parent>[\s\S]*?<\/parent>/, "").replace(/<properties>[\s\S]*?<\/properties>/, ""), "version") ?? parentVersion;
  if (own) vars.set("project.version", own);
  // Properties may refer to each other: a few passes settle the usual chains.
  for (let pass = 0; pass < 3; pass++) {
    for (const [k, v] of vars) {
      const r = interpolated(v) ? resolve(v, vars) : undefined;
      if (r) vars.set(k, r);
    }
  }

  const managed = new Set(
    [...text.matchAll(/<dependencyManagement>([\s\S]*?)<\/dependencyManagement>/g)].map((m) => [m.index! + m[0].indexOf(m[1]!), m.index! + m[0].length - "</dependencyManagement>".length] as const),
  );
  const inManaged = (at: number) => [...managed].some(([a, b]) => at >= a && at < b);
  const found = new Map<string, { dep: Dependency; managed: boolean }>();
  for (const m of text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const body = m[1]!;
    const group = tagIn(body, "groupId");
    const artifact = tagIn(body, "artifactId");
    if (!group || !artifact || interpolated(group) || interpolated(artifact)) continue;
    const name = `${group}:${artifact}`;
    const isManaged = inManaged(m.index!);
    const raw = tagIn(body, "version");
    if (!raw) continue;
    const version = interpolated(raw) ? resolve(raw, vars) : raw;
    if (!version || /^[[(]/.test(version)) continue;
    const dep: Dependency = {
      name,
      range: version,
      ecosystem: "maven",
      manifest,
      line: lineAt(m.index! + m[0].indexOf("<artifactId>")),
      ...(tagIn(body, "scope") === "test" && { dev: true }),
    };
    const seen = found.get(name);
    // A dependency's own version wins over the managed one.
    if (!seen || (seen.managed && !isManaged)) found.set(name, { dep, managed: isManaged });
  }
  const p = /<parent>([\s\S]*?)<\/parent>/.exec(text);
  const pGroup = p && tagIn(p[1]!, "groupId");
  const pArtifact = p && tagIn(p[1]!, "artifactId");
  const pVersion = parentVersion && (interpolated(parentVersion) ? resolve(parentVersion, vars) : parentVersion);
  if (p && pGroup && pArtifact && pVersion && !interpolated(pGroup) && !interpolated(pArtifact) && !found.has(`${pGroup}:${pArtifact}`)) {
    const line = lineAt(p.index! + p[0].indexOf("<artifactId>"));
    found.set(`${pGroup}:${pArtifact}`, { dep: { name: `${pGroup}:${pArtifact}`, range: pVersion, ecosystem: "maven", manifest, line }, managed: false });
  }
  return [...found.values()].map((v) => v.dep).sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

const GRADLE_CONFIGS =
  "implementation|api|compileOnly|runtimeOnly|testImplementation|testRuntimeOnly|testCompileOnly|androidTestImplementation|debugImplementation|kapt|ksp|annotationProcessor|classpath|compile|testCompile";
const GRADLE = new RegExp(`\\b(${GRADLE_CONFIGS})\\s*\\(?\\s*(?:platform\\s*\\(\\s*)?["']([\\w.-]+):([\\w.-]+):([^"':@]+)(?:@\\w+)?["']`, "g");

/** Simple string variables a Gradle build file defines: `val x = "1.2"`, `def x = '1.2'`, `ext.x = '1.2'`, `ext { x = '1.2' }`. */
function gradleVars(text: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const m of text.matchAll(/^\s*(?:val|var|def|(?:project\.)?ext\.|extra\[?)\s*["']?([A-Za-z_][\w.]*)["']?\]?\s*(?::\s*String\s*)?=\s*(["'])([^"'$]+)\2/gm)) {
    vars.set(m[1]!, m[3]!.trim());
  }
  for (const block of text.matchAll(/\bext\s*\{([\s\S]*?)\}/g)) {
    for (const m of block[1]!.matchAll(/^\s*(?:set\(\s*)?["']?([A-Za-z_][\w.]*)["']?\s*[=,]\s*(["'])([^"'$]+)\2/gm)) vars.set(m[1]!, m[3]!.trim());
  }
  return vars;
}

/**
 * build.gradle and build.gradle.kts: string notation, `implementation("group:artifact:1.2.3")`, with `$x` or `${x}`
 * taken from a string variable the same file defines.
 */
export function gradle(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  const vars = gradleVars(text);
  text.split("\n").forEach((raw, i) => {
    if (/^\s*\/\//.test(raw)) return;
    for (const m of raw.matchAll(GRADLE)) {
      const written = m[4]!.trim();
      const version = interpolated(written) ? resolve(written, vars) : written;
      if (!version || /[+[(]/.test(version)) continue;
      // testImplementation, androidTestImplementation and the like: only the tests' classpath.
      const dev = /^(test|androidTest)/.test(m[1]!);
      deps.push({ name: `${m[2]}:${m[3]}`, range: version, ecosystem: "maven", manifest, line: i + 1, ...(dev && { dev }) });
    }
  });
  return deps;
}

/**
 * A Gradle version catalog (gradle/libs.versions.toml): each `[libraries]` entry with a version written out or from
 * `[versions]`, as `"g:a:v"`, `{ module = "g:a", version = … }` or `{ group, name, version.ref }`. A rich version
 * (`{ strictly, require, prefer }`) reads the first of those set. Plugins and bundles aren't dependencies of their own.
 */
export function versionCatalog(manifest: string, text: string): Dependency[] {
  const versions = new Map<string, string>();
  const libraries: { line: number; key: string; value: string }[] = [];
  let section = "";
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) return;
    const header = /^\[([\w.-]+)\]$/.exec(line);
    if (header) {
      section = header[1]!;
      return;
    }
    const kv = /^["']?([\w.-]+)["']?\s*=\s*(.+)$/.exec(line);
    if (!kv) return;
    if (section === "versions") {
      const value = kv[2]!.trim();
      const literal = value.startsWith("{") ? richVersion(value) : unquote(value);
      if (literal) versions.set(kv[1]!, literal);
    } else if (section === "libraries") libraries.push({ line: i + 1, key: kv[1]!, value: kv[2]!.trim() });
  });
  const deps: Dependency[] = [];
  for (const lib of libraries) {
    let name: string | undefined;
    let version: string | undefined;
    if (/^["']/.test(lib.value)) {
      const parts = unquote(lib.value).split(":");
      if (parts.length < 3) continue;
      name = `${parts[0]}:${parts[1]}`;
      version = parts[2];
    } else if (lib.value.startsWith("{")) {
      const field = (k: string) => new RegExp(`(?:^|[{,\\s])${k.replace(".", "\\.")}\\s*=\\s*(["'])([^"']*)\\1`).exec(lib.value)?.[2];
      const module = field("module");
      const group = field("group");
      const artifact = field("name");
      name = module ?? (group && artifact ? `${group}:${artifact}` : undefined);
      const ref = field("version.ref");
      const rich = /version\s*=\s*(\{[^}]*\})/.exec(lib.value)?.[1];
      version = ref ? versions.get(ref) : rich ? richVersion(rich) : field("version");
    }
    if (!name || !version || !/^[\w.-]+:[\w.-]+$/.test(name) || interpolated(version) || /[+[(]/.test(version)) continue;
    deps.push({ name, range: version, ecosystem: "maven", manifest, line: lib.line });
  }
  return deps;
}

/** `{ strictly = "1.2", require = "1.1", prefer = "1.2.1" }`: the first of strictly, require, prefer that's set. */
function richVersion(table: string): string | undefined {
  for (const k of ["strictly", "require", "prefer"]) {
    const v = new RegExp(`\\b${k}\\s*=\\s*(["'])([^"']+)\\1`).exec(table)?.[2];
    if (v && !/[+[(]/.test(v)) return v;
  }
  return undefined;
}

/** .csproj, .fsproj and .vbproj: `<PackageReference Include="X" Version="1.2.3" />`, or with `<Version>` inside. */
export function msbuildProject(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  const lineAt = (index: number) => text.slice(0, index).split("\n").length;
  for (const m of text.matchAll(/<PackageReference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PackageReference>)/g)) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*"([^"]+)"`).exec(m[1]!)?.[1];
    const name = attr("Include") ?? attr("Update");
    let version = attr("Version") ?? (m[2] ? /<Version>\s*([^<]+?)\s*<\/Version>/.exec(m[2])?.[1] : undefined);
    if (!name || !version || interpolated(version)) continue;
    // `[1.2.3]` pins exactly; other bracketed ranges aren't one version.
    const exact = /^\[([^,\]]+)\]$/.exec(version);
    if (exact) version = exact[1]!;
    else if (/[[(,]/.test(version)) continue;
    deps.push({ name, range: version.trim(), ecosystem: "nuget", manifest, line: lineAt(m.index!) });
  }
  return deps;
}

/** composer.json: `require` and `require-dev`, as `"vendor/name": "^7.4"`. PHP itself and its extensions aren't packages. */
export function composerJson(manifest: string, text: string): Dependency[] {
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text);
  } catch {
    return [];
  }
  const lines = text.split("\n");
  const deps: Dependency[] = [];
  for (const section of ["require", "require-dev"]) {
    const entries = doc[section];
    if (!entries || typeof entries !== "object") continue;
    const start = lines.findIndex((l) => l.trim().startsWith(`"${section}"`));
    for (const [name, range] of Object.entries(entries as Record<string, unknown>)) {
      if (!name.includes("/") || typeof range !== "string") continue;
      const at = lines.findIndex((l, i) => i > start && l.trim().startsWith(`"${name}"`));
      deps.push({ name: name.toLowerCase(), range, ecosystem: "packagist", manifest, ...(at >= 0 && { line: at + 1 }), ...(section === "require-dev" && { dev: true }) });
    }
  }
  return deps;
}

/**
 * pubspec.yaml: `dependencies` and `dev_dependencies`, each `name: ^1.2.0`, or a map with `version:`. The SDK's own
 * packages (`sdk: flutter`), git and path packages, and ones hosted anywhere but pub.dev aren't on pub.dev.
 */
export function pubspec(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  let section = "";
  let open: { name: string; line: number; version?: string; elsewhere: boolean; indent: number } | undefined;
  const flush = () => {
    if (open && !open.elsewhere)
      deps.push({ name: open.name, range: open.version ?? "*", ecosystem: "pub", manifest, line: open.line, ...(section === "dev_dependencies" && { dev: true }) });
    open = undefined;
  };
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, "");
    if (!line.trim() || line.trim().startsWith("#")) return;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      flush();
      section = line.trim().replace(/:$/, "");
      return;
    }
    if (section !== "dependencies" && section !== "dev_dependencies") return;
    if (open && indent > open.indent) {
      const m = /^(version|sdk|git|path|hosted):\s*(.*)$/.exec(line.trim());
      if (m?.[1] === "version") open.version = unquote(m[2]!);
      else if (m?.[1] === "hosted") open.elsewhere ||= Boolean(m[2]) && !/pub\.dev|pub\.dartlang\.org/.test(m[2]!);
      else if (m) open.elsewhere = true;
      // `hosted:` as a map names its server on the next line.
      const url = /^url:\s*(.+)$/.exec(line.trim());
      if (url && !/pub\.dev|pub\.dartlang\.org/.test(url[1]!)) open.elsewhere = true;
      return;
    }
    flush();
    const m = /^([a-z_][a-z0-9_]*):\s*(.*)$/.exec(line.trim());
    if (!m) return;
    open = { name: m[1]!, line: i + 1, indent, elsewhere: false, ...(m[2] && { version: unquote(m[2]) }) };
    if (open.version === "any" || open.version === "") open.version = "*";
  });
  flush();
  return deps;
}

/**
 * mix.exs: each `{:plug, "~> 1.14"}` in the deps list, with `hex: :real_name` when it's renamed. Git, GitHub, path
 * and umbrella deps aren't on Hex, and a private organization's packages aren't public.
 */
export function mixExs(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/#.*$/, "");
    for (const m of line.matchAll(/\{\s*:(\w+)\s*,\s*"([^"]+)"([^}]*)\}/g)) {
      const options = m[3]!;
      if (/\b(git|github|path|in_umbrella|organization)\s*:/.test(options)) continue;
      const renamed = /\bhex\s*:\s*:"?(\w+)"?/.exec(options)?.[1];
      // `only: :dev` or `only: [:dev, :test]`: never in a release.
      const only = /\bonly\s*:\s*(\[[^\]]*\]|:\w+)/.exec(options)?.[1];
      const dev = only !== undefined && !/:prod\b/.test(only);
      deps.push({ name: renamed ?? m[1]!, range: m[2]!, ecosystem: "hex", manifest, line: i + 1, ...(dev && { dev }) });
    }
  });
  return deps;
}

/** `1.2.3` → its next major or minor, as the bound of a semver range. */
const nextOf = (v: string, part: "major" | "minor") => {
  const [major = 0, minor = 0] = v.split(".").map(Number);
  return part === "major" ? `${major + 1}.0.0` : `${major}.${minor + 1}.0`;
};

/**
 * Package.swift: each `.package(url:, …)` with a version requirement, as a semver range: `from:` and
 * `.upToNextMajor(from:)` up to the next major, `.upToNextMinor(from:)` the next minor, `exact:` one version, and
 * `"1.0.0"..<"2.0.0"` as written. Branches, revisions and local paths have no version. Named by repository, as OSV
 * names Swift packages.
 */
export function packageSwift(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  const lineAt = (index: number) => text.slice(0, index).split("\n").length;
  // Whole-line comments only: a `//` later in a line is usually a URL's.
  const code = text.replace(/^\s*\/\/.*$/gm, (c) => " ".repeat(c.length));
  for (const m of code.matchAll(/\.package\s*\(((?:[^()]|\([^()]*\))*)\)/g)) {
    const body = m[1]!;
    const url = /\burl\s*:\s*"([^"]+)"/.exec(body)?.[1];
    if (!url) continue;
    const v = (re: RegExp) => re.exec(body)?.[1];
    const minor = v(/upToNextMinor\s*\(\s*from\s*:\s*"([^"]+)"/);
    const from = v(/\bfrom\s*:\s*"([^"]+)"/);
    const exact = v(/\bexact\s*:\s*"([^"]+)"/) ?? v(/\.exact\s*\(\s*"([^"]+)"/);
    const span = /"([^"]+)"\s*(\.\.<|\.\.\.)\s*"([^"]+)"/.exec(body);
    const range = minor
      ? `>=${minor} <${nextOf(minor, "minor")}`
      : from
        ? `>=${from} <${nextOf(from, "major")}`
        : exact
          ? exact
          : span
            ? `>=${span[1]} ${span[2] === "..<" ? "<" : "<="}${span[3]}`
            : undefined;
    if (!range) continue;
    deps.push({ name: swiftKey(url), range, ecosystem: "swift", manifest, line: lineAt(m.index! + m[0].indexOf("url")) });
  }
  return deps;
}

/**
 * A GitHub Actions workflow or action.yml: each `uses: owner/repo@ref`, or `owner/repo/path@ref` for an action in a
 * subdirectory (named by its repository, as OSV names actions). `range` is the ref as written (`v4`, `v4.1.7` or a
 * commit), which the registry lookup resolves to a release. Local actions and Docker images aren't on GitHub.
 */
export function workflowUses(manifest: string, text: string): Dependency[] {
  const deps: Dependency[] = [];
  text.split("\n").forEach((raw, i) => {
    const m = /^\s*(?:-\s*)?uses\s*:\s*["']?([^"'\s#]+)/.exec(raw);
    if (!m || m[1]!.startsWith("./") || m[1]!.startsWith("docker://")) return;
    const at = m[1]!.lastIndexOf("@");
    if (at <= 0) return;
    const [owner, repo, ...rest] = m[1]!.slice(0, at).split("/");
    const ref = m[1]!.slice(at + 1);
    if (!owner || !repo || !ref || interpolated(ref)) return;
    const path = rest.filter(Boolean).join("/");
    deps.push({ name: `${owner}/${repo}`, range: ref, ecosystem: "actions", manifest, line: i + 1, ...(path && { path }) });
  });
  return deps;
}
