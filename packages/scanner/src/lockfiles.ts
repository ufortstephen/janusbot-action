import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import type { Ecosystem } from "./types.ts";

/**
 * The versions a lockfile installs for a manifest's direct dependencies. Lookups take the declared range too,
 * since yarn.lock keys entries by range.
 */
export type LockedVersions = (name: string, range: string) => string | undefined;

/** The lockfiles each registry's tools write. go.mod already pins exact versions; Maven and Gradle don't lock. */
const LOCKFILES: Partial<Record<Ecosystem, string[]>> = {
  npm: ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"],
  pypi: ["poetry.lock", "uv.lock", "Pipfile.lock"],
  cargo: ["Cargo.lock"],
  rubygems: ["Gemfile.lock"],
  nuget: ["packages.lock.json"],
  packagist: ["composer.lock"],
  pub: ["pubspec.lock"],
  hex: ["mix.lock"],
  swift: ["Package.resolved"],
  maven: ["gradle.lockfile"],
};

/**
 * Finds the lockfile that installs `manifest` and reads the versions it installs. A workspace's lockfile above it
 * that lists its directory as a member wins: the package manager installs from that one, and a lockfile left in the
 * member's own directory is stale. Otherwise the nearest one (its own directory, then each parent up to the repo
 * root). Undefined when there's none we can read.
 */
export async function lockedVersions(root: string, manifest: string, ecosystem: Ecosystem): Promise<LockedVersions | undefined> {
  for (const f of await lockfilesFor(root, manifest, ecosystem)) {
    const lookup = parseLockfile(f.name, f.text, f.importer);
    if (lookup) return lookup;
  }
  return undefined;
}

/** A lockfile that may install a manifest: its name, path from the repo root, text, and the manifest's importer key. */
interface Lockfile {
  name: string;
  path: string;
  text: string;
  importer: string;
}

/** The lockfiles that may install `manifest`, the one the package manager uses first (see `lockedVersions`). */
async function lockfilesFor(root: string, manifest: string, ecosystem: Ecosystem): Promise<Lockfile[]> {
  const names = LOCKFILES[ecosystem];
  if (!names) return [];
  const manifestDir = posix.dirname(manifest);
  const found: (Lockfile & { own: boolean })[] = [];
  for (let dir = manifestDir; ; dir = posix.dirname(dir)) {
    for (const name of names) {
      try {
        // bun.lockb is binary: latin1 keeps each byte as one character.
        const text = await readFile(join(root, dir, name), name === "bun.lockb" ? "latin1" : "utf8");
        const importer = posix.relative(dir === "." ? "" : dir, manifestDir === "." ? "" : manifestDir) || ".";
        found.push({ name, path: posix.join(dir, name), text, importer, own: dir === manifestDir });
      } catch {
        // Not there.
      }
    }
    if (dir === "." || dir === "/" || dir === "") break;
  }
  const workspace = found.find((f) => !f.own && listsMember(f.name, f.text, f.importer));
  return workspace ? [workspace] : found;
}

/** A package a lockfile installs only because other packages need it. */
export interface InstalledPackage {
  name: string;
  version: string;
  /** The chain from a direct dependency of the manifest down to it, e.g. `["vite", "chokidar"]` for braces. */
  via: string[];
  /** The line its entry starts on in the lockfile, when found. */
  line?: number;
  /** Installed only for the manifest's development dependencies: nothing it declares for runtime needs it. */
  dev?: boolean;
}

/**
 * Every package the lockfile that installs `manifest` installs only for other packages, with the shortest chain from
 * a direct dependency to it: package-lock.json or npm-shrinkwrap.json v2 and v3, pnpm-lock.yaml v5 to v9, and
 * yarn.lock, classic or Berry; for other registries, poetry.lock, uv.lock, Cargo.lock, Gemfile.lock,
 * packages.lock.json, composer.lock and mix.lock, from the manifest's `declared` packages.
 */
export async function transitivePackages(
  root: string,
  manifest: string,
  ecosystem: Ecosystem = "npm",
  declared: string[] = [],
  /** The declared packages that are only for development: what only they pull in is marked `dev`. */
  dev: string[] = [],
): Promise<{ lockfile: string; packages: InstalledPackage[] } | undefined> {
  const [first] = await lockfilesFor(root, manifest, ecosystem);
  if (!first) return undefined;
  try {
    // The tree from the roots `only` lets through (all of them, or the runtime ones).
    let tree: (only?: (name: string) => boolean) => InstalledPackage[];
    let lockfile = first.path;
    if (ecosystem !== "npm" && !lockGraph(first.name, first.text)) tree = () => flatPackages(first.name, first.text, declared, ecosystem);
    else if (ecosystem !== "npm") tree = (only) => lockfileTree(first.name, first.text, only ? declared.filter(only) : declared);
    else if (first.name === "pnpm-lock.yaml") tree = (only) => pnpmLockTree(first.text, first.importer, only);
    else if (first.name === "bun.lock") tree = (only) => bunLockTree(first.text, first.importer, only);
    else if (first.name === "bun.lockb") {
      // A binary lockfile has no lines to point at: each package points at the dependency in package.json that brings it.
      const lines = (await readFile(join(root, manifest), "utf8")).split("\n");
      const lineOf = (name: string) => lines.findIndex((l) => l.includes(`"${name}"`)) + 1 || undefined;
      tree = (only) => bunLockbTree(first.text, first.importer, only).map((p) => ({ ...p, line: p.via[0] ? lineOf(p.via[0]) : undefined }));
      lockfile = manifest;
    } else if (first.name === "yarn.lock") {
      const pkg = JSON.parse(await readFile(join(root, manifest), "utf8")) as Record<string, Record<string, string> | undefined>;
      const direct = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
      tree = (only) => yarnLockTree(first.text, only ? Object.fromEntries(Object.entries(direct).filter(([n]) => only(n))) : direct);
    } else tree = (only) => packageLockTree(first.text, first.importer, only);
    const packages = tree();
    if (dev.length === 0) return { lockfile, packages };
    const isDev = new Set(dev);
    const runtime = new Set(tree((n) => !isDev.has(n)).map((p) => `${p.name}@${p.version}`));
    return { lockfile, packages: packages.map((p) => (runtime.has(`${p.name}@${p.version}`) ? p : { ...p, dev: true })) };
  } catch {
    return undefined;
  }
}

/**
 * The packages reached from `roots` through `needs`, breadth first: each node reached only through another, once per
 * name and version, by the shortest chain of names from a root.
 */
export function walk(
  roots: string[],
  needs: (node: string) => string[],
  about: (node: string) => { name: string; version?: string; line?: number } | undefined,
): InstalledPackage[] {
  const chains = new Map<string, string[]>();
  const queue: string[] = [];
  for (const node of roots) if (!chains.has(node)) {
    chains.set(node, []);
    queue.push(node);
  }
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    const chain = [...chains.get(node)!, about(node)?.name ?? node];
    for (const next of needs(node)) {
      if (chains.has(next)) continue;
      chains.set(next, chain);
      queue.push(next);
    }
  }
  const out = new Map<string, InstalledPackage>();
  for (const [node, via] of chains) {
    const info = about(node);
    if (via.length === 0 || !info?.version || out.has(`${info.name}@${info.version}`)) continue;
    out.set(`${info.name}@${info.version}`, { name: info.name, version: info.version, via, ...(info.line && { line: info.line }) });
  }
  return [...out.values()];
}

/**
 * pnpm-lock.yaml's packages reached from the importer's dependencies: `snapshots` in v9, `packages` before, whose
 * entries list what each needs at the exact version installed (`name@1.2.3(peer@4.5.6)`; `/name/1.2.3_peer` in v5).
 */
export function pnpmLockTree(text: string, importer = ".", only: (name: string) => boolean = () => true): InstalledPackage[] {
  const lines = text.split("\n");
  const section = lines.includes("snapshots:") ? "snapshots:" : "packages:";
  const v5 = /^lockfileVersion:\s*'?5/m.test(text);
  // `name` at `raw` as a node key: an alias (`string-width@4.2.3`) names its own package; links aren't installs here.
  const keyOf = (name: string, raw: string) => {
    if (/^(link|file|workspace):/.test(raw)) return undefined;
    if (/^@?[^@\d][^@]*@/.test(raw)) return raw;
    return v5 ? `${name}/${raw}` : `${name}@${raw}`;
  };
  const nodes = new Map<string, { line: number; needs: string[] }>();
  const at = lines.indexOf(section);
  let current: { line: number; needs: string[] } | undefined;
  let inNeeds = false;
  for (let i = at + 1; at !== -1 && i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = indentOf(line);
    if (indent === 0) break;
    if (indent === 2) {
      current = { line: i + 1, needs: [] };
      // A package that needs nothing is written `name@1.0.0: {}`.
      nodes.set(unquote(line.trim().replace(/:(\s*\{\})?$/, "")).replace(/^\//, ""), current);
      continue;
    }
    if (indent === 4) {
      inNeeds = line.trim() === "dependencies:" || line.trim() === "optionalDependencies:";
      continue;
    }
    if (!inNeeds || indent !== 6 || !current) continue;
    const m = /^((?:'[^']+'|"[^"]+"|[^:\s]+)):\s*(.+)$/.exec(line.trim());
    const key = m && keyOf(unquote(m[1]!), unquote(m[2]!));
    if (key) current.needs.push(key);
  }
  const roots = [...pnpmImporter(text, importer)]
    .filter(([name]) => only(name))
    .map(([name, raw]) => keyOf(name, raw))
    .filter((k): k is string => Boolean(k));
  return walk(
    roots,
    (key) => nodes.get(key)?.needs ?? [],
    (key) => {
      const bare = key.replace(/\(.*$/, "");
      const cut = v5 ? bare.lastIndexOf("/") : bare.lastIndexOf("@");
      if (cut <= 0) return undefined;
      return { name: bare.slice(0, cut), version: pnpmVersion(bare.slice(cut + 1)), line: nodes.get(key)?.line };
    },
  );
}

/**
 * yarn.lock's packages reached from the manifest's own ranges (`direct`): classic (`a@^1:` with `dependencies:`
 * listing `b "^2"`) or Berry (`"a@npm:^1":` listing `b: "npm:^2"`). Each needed range resolves through the entry
 * whose header names it.
 */
export function yarnLockTree(text: string, direct: Record<string, string>): InstalledPackage[] {
  const spec = (name: string, range: string) => `${name}@${range.replace(/^npm:/, "")}`;
  const entries: { name: string; version?: string; line: number; needs: string[] }[] = [];
  const bySpec = new Map<string, number>();
  let current: (typeof entries)[number] | undefined;
  let inNeeds = false;
  text.split("\n").forEach((line, i) => {
    if (!line.trim() || line.startsWith("#")) return;
    const indent = indentOf(line);
    if (indent === 0 && line.trimEnd().endsWith(":")) {
      // Classic quotes each spec (`"a@^1", "a@^2":`), Berry the whole header (`"a@npm:^1, a@npm:^2":`).
      const specs = unquote(line.trimEnd().slice(0, -1)).split(/,\s*/).map(unquote).filter((s) => s !== "__metadata");
      const first = specs[0] ?? "";
      const at = first.lastIndexOf("@");
      current = at > 0 ? { name: first.slice(0, at), line: i + 1, needs: [] } : undefined;
      if (!current) return;
      entries.push(current);
      for (const s of specs) {
        const cut = s.lastIndexOf("@");
        if (cut > 0) bySpec.set(spec(s.slice(0, cut), s.slice(cut + 1)), entries.length - 1);
      }
      inNeeds = false;
      return;
    }
    if (!current) return;
    if (indent === 2) {
      const v = /^version:?\s+"?([^"\s]+)"?\s*$/.exec(line.trim());
      if (v) current.version = v[1];
      inNeeds = line.trim() === "dependencies:" || line.trim() === "optionalDependencies:";
      return;
    }
    if (!inNeeds || indent !== 4) return;
    const m = /^((?:"[^"]+"|[^\s:]+)):?\s+(.+)$/.exec(line.trim());
    if (m) current.needs.push(spec(unquote(m[1]!), unquote(m[2]!)));
  });
  const nodeOf = (s: string) => bySpec.get(s);
  const roots = Object.entries(direct)
    .map(([n, r]) => nodeOf(spec(n, r)))
    .filter((x): x is number => x !== undefined);
  return walk(
    roots.map(String),
    (node) =>
      entries[Number(node)]!.needs.map(nodeOf)
        .filter((x): x is number => x !== undefined)
        .map(String),
    (node) => {
      const e = entries[Number(node)];
      return e && { name: e.name, version: e.version, line: e.line };
    },
  );
}

/** A lockfile as a graph: each package by key, what it needs (keys), and how a declared name finds its key. */
interface LockGraph {
  nodes: Map<string, { name: string; version: string; line: number; needs: string[] }>;
  keyOf: (name: string) => string | undefined;
}

/**
 * The packages a Python, Cargo, RubyGems, NuGet, Composer or Mix lockfile installs only for others, from the
 * manifest's declared packages (`declared`) outwards. Pipfile.lock, pubspec.lock and Package.resolved are left out:
 * they list versions but not what needs what.
 */
export function lockfileTree(file: string, text: string, declared: string[]): InstalledPackage[] {
  const graph = lockGraph(file, text);
  if (!graph) return [];
  const roots = declared.map(graph.keyOf).filter((k): k is string => Boolean(k));
  return walk(
    roots,
    (key) => graph.nodes.get(key)?.needs ?? [],
    (key) => graph.nodes.get(key),
  );
}

function lockGraph(file: string, text: string): LockGraph | undefined {
  switch (file) {
    case "poetry.lock":
    case "uv.lock":
      return tomlPackages(text, pypiKey);
    case "Cargo.lock":
      return tomlPackages(text, (n) => n);
    case "Gemfile.lock":
      return gemGraph(text);
    case "packages.lock.json":
      return nugetGraph(text);
    case "composer.lock":
      return composerGraph(text);
    case "mix.lock":
      return mixGraph(text);
  }
  return undefined;
}

/** composer.lock's `packages` and `packages-dev`, each with the packages it `require`s (not PHP or its extensions). */
function composerGraph(text: string): LockGraph {
  type Entry = { name?: string; version?: string; require?: Record<string, string> };
  const lock = JSON.parse(text) as { packages?: Entry[]; "packages-dev"?: Entry[] };
  const nodes: LockGraph["nodes"] = new Map();
  const lines = text.split("\n");
  for (const p of [...(lock.packages ?? []), ...(lock["packages-dev"] ?? [])]) {
    if (!p.name || !p.version) continue;
    const key = p.name.toLowerCase();
    const line = lines.findIndex((l) => l.trim() === `"name": "${p.name}",`) + 1;
    // Tags are often written `v6.4.2`; OSV's ranges and Packagist's versions aren't.
    const version = p.version.replace(/^v(?=\d)/, "");
    nodes.set(key, { name: key, version, line, needs: Object.keys(p.require ?? {}).filter((n) => n.includes("/")).map((n) => n.toLowerCase()) });
  }
  return { nodes, keyOf: (name) => (nodes.has(name.toLowerCase()) ? name.toLowerCase() : undefined) };
}

/**
 * mix.lock: one line per app, `"plug": {:hex, :plug, "1.16.1", "<hash>", [:mix], [{:mime, "~> 1.0 or ~> 2.0",
 * [hex: :mime, repo: "hexpm", optional: false]}], "hexpm", "<hash>"}`. Git and path deps aren't on Hex.
 */
function mixGraph(text: string): LockGraph {
  const nodes: LockGraph["nodes"] = new Map();
  text.split("\n").forEach((line, i) => {
    const m = /^\s*"([\w]+)":\s*\{:hex,\s*:"?([\w]+)"?,\s*"([^"]+)"/.exec(line);
    if (!m) return;
    const needs = [...line.matchAll(/\{:"?(\w+)"?,\s*"[^"]*",\s*\[hex:\s*:"?(\w+)"?/g)].map((d) => d[1]!);
    nodes.set(m[1]!, { name: m[2]!, version: m[3]!, line: i + 1, needs });
  });
  return { nodes, keyOf: (name) => (nodes.has(name) ? name : [...nodes].find(([, n]) => n.name === name)?.[0]) };
}

/**
 * `[[package]]` tables (poetry.lock, uv.lock, Cargo.lock), each with what it needs: poetry's `[package.dependencies]`
 * keys, or a `dependencies = [...]` array of `{ name = "x" }` (uv) or `"x"`, `"x 1.2.3"` (Cargo, which names the
 * version when it locks a crate at several).
 */
function tomlPackages(text: string, norm: (name: string) => string): LockGraph {
  const nodes: LockGraph["nodes"] = new Map();
  const versions = new Map<string, string[]>();
  let current: { name: string; version: string; line: number; needs: string[]; raw: string[] } | undefined;
  const all: NonNullable<typeof current>[] = [];
  let section = "";
  let inArray = false;
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inArray = false;
      section = line;
      if (line === "[[package]]") all.push((current = { name: "", version: "", line: i + 1, needs: [], raw: [] }));
      return;
    }
    if (!current) return;
    if (section === "[[package]]") {
      const m = /^(name|version)\s*=\s*"([^"]+)"/.exec(line);
      if (m) current[m[1] as "name" | "version"] = m[2]!;
      if (/^dependencies\s*=\s*\[/.test(line)) {
        current.raw.push(...arrayItems(line.slice(line.indexOf("[") + 1)));
        inArray = !line.includes("]");
        return;
      }
      if (inArray) {
        current.raw.push(...arrayItems(line));
        if (line.includes("]")) inArray = false;
      }
      return;
    }
    // poetry: the dependency's name is the key.
    if (section === "[package.dependencies]") {
      const m = /^"?([A-Za-z0-9_.-]+)"?\s*=/.exec(line);
      if (m) current.raw.push(m[1]!);
    }
  });
  for (const p of all) if (p.name) versions.set(norm(p.name), [...(versions.get(norm(p.name)) ?? []), p.version]);
  const keyOf = (name: string, version?: string) => {
    const n = norm(name);
    const vs = versions.get(n);
    if (!vs) return undefined;
    return vs.length > 1 ? `${n} ${version ?? vs[0]}` : n;
  };
  for (const p of all) {
    if (!p.name) continue;
    const needs = p.raw.map((r) => {
      const [name, version] = r.split(" ");
      return keyOf(name!, version);
    });
    nodes.set(keyOf(p.name, p.version)!, { name: p.name, version: p.version, line: p.line, needs: needs.filter((k): k is string => Boolean(k)) });
  }
  return { nodes, keyOf: (name) => keyOf(name) };
}

/** The package names in one line of a TOML array: `{ name = "x", ... }` (uv) or `"x 1.2.3 (registry+...)"` (Cargo). */
function arrayItems(line: string): string[] {
  const uv = [...line.matchAll(/name\s*=\s*"([^"]+)"/g)].map((m) => m[1]!);
  if (uv.length) return uv;
  return [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1]!.replace(/\s*\(.*\)$/, ""));
}

/** Gemfile.lock's `specs:`, each gem four spaces in as `name (1.2.3)`, with what it needs six spaces in. */
function gemGraph(text: string): LockGraph {
  const nodes: LockGraph["nodes"] = new Map();
  let inSpecs = false;
  let current: { name: string; version: string; line: number; needs: string[] } | undefined;
  text.split("\n").forEach((line, i) => {
    if (/^\S/.test(line)) return void (inSpecs = false);
    if (line.trim() === "specs:") return void (inSpecs = true);
    if (!inSpecs) return;
    const gem = /^ {4}([^\s(]+) \(([^)]+)\)$/.exec(line);
    if (gem) {
      current = { name: gem[1]!, version: gem[2]!.replace(/-(x86|arm|aarch|universal|java|x64|mingw).*$/, ""), line: i + 1, needs: [] };
      if (!nodes.has(current.name)) nodes.set(current.name, current);
      return;
    }
    const need = /^ {6}([^\s(]+)/.exec(line);
    if (need && current) current.needs.push(need[1]!);
  });
  return { nodes, keyOf: (name) => (nodes.has(name) ? name : undefined) };
}

/** NuGet's packages.lock.json: each framework's packages by lower-case id, with the ids each depends on. */
function nugetGraph(text: string): LockGraph {
  const lock = JSON.parse(text) as { dependencies?: Record<string, Record<string, { resolved?: string; dependencies?: Record<string, string> }>> };
  const nodes: LockGraph["nodes"] = new Map();
  const lines = text.split("\n");
  for (const framework of Object.values(lock.dependencies ?? {})) {
    for (const [name, value] of Object.entries(framework)) {
      const key = name.toLowerCase();
      if (!value.resolved || nodes.has(key)) continue;
      const line = lines.findIndex((l) => l.trim().startsWith(`"${name}": {`)) + 1;
      nodes.set(key, { name, version: value.resolved, line, needs: Object.keys(value.dependencies ?? {}).map((n) => n.toLowerCase()) });
    }
  }
  return { nodes, keyOf: (name) => (nodes.has(name.toLowerCase()) ? name.toLowerCase() : undefined) };
}

interface LockEntry {
  version?: string;
  link?: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** Where node looks next for a package required from `key`: the enclosing package's folder, then the root's. */
const parentKey = (key: string) => (key === "" ? undefined : key.includes("/node_modules/") ? key.slice(0, key.lastIndexOf("/node_modules/")) : "");
const nameOfKey = (key: string) => key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);

/**
 * package-lock.json's `packages` walked as node resolves them, from the importer's own dependencies (dev ones too)
 * outwards: each package reached only through another, once per name and version, by the shortest chain.
 */
export function packageLockTree(text: string, importer = ".", only: (name: string) => boolean = () => true): InstalledPackage[] {
  const pkgs = (JSON.parse(text) as { packages?: Record<string, LockEntry> }).packages;
  if (!pkgs) return [];
  const home = importer === "." ? "" : importer;
  const resolve = (name: string, from: string) => {
    for (let at: string | undefined = from; at !== undefined; at = parentKey(at)) {
      const key = `${at ? `${at}/` : ""}node_modules/${name}`;
      if (pkgs[key]) return pkgs[key].link ? undefined : key;
    }
    return undefined;
  };
  const needs = (e: LockEntry | undefined, own = false) =>
    Object.keys({ ...e?.dependencies, ...(own ? e?.devDependencies : {}), ...e?.optionalDependencies, ...e?.peerDependencies });
  const chains = new Map<string, string[]>();
  const queue: string[] = [];
  for (const name of needs(pkgs[home], true).filter(only)) {
    const key = resolve(name, home);
    if (key && !chains.has(key)) {
      chains.set(key, []);
      queue.push(key);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i]!;
    const chain = [...chains.get(key)!, nameOfKey(key)];
    for (const name of needs(pkgs[key])) {
      const next = resolve(name, key);
      if (next && !chains.has(next)) {
        chains.set(next, chain);
        queue.push(next);
      }
    }
  }
  // Where each entry starts, for pointing a finding at it: npm writes `packages` entries four spaces in.
  const lines = new Map<string, number>();
  text.split("\n").forEach((l, i) => {
    const m = /^ {4}"([^"]+)": \{/.exec(l);
    if (m && !lines.has(m[1]!)) lines.set(m[1]!, i + 1);
  });
  const out = new Map<string, InstalledPackage>();
  for (const [key, via] of chains) {
    const version = pkgs[key]?.version;
    const name = nameOfKey(key);
    if (via.length === 0 || !version || out.has(`${name}@${version}`)) continue;
    out.set(`${name}@${version}`, { name, version, via, ...(lines.has(key) && { line: lines.get(key) }) });
  }
  return [...out.values()];
}

/** Whether a workspace lockfile records `importer` as one of its members: pnpm's `importers`, npm's `packages`. */
export function listsMember(file: string, text: string, importer: string): boolean {
  if (importer === ".") return false;
  try {
    if (file === "pnpm-lock.yaml") {
      const lines = text.split("\n");
      const at = lines.indexOf("importers:");
      return at !== -1 && lines.slice(at + 1).some((l) => indentOf(l) === 2 && unquote(l.trim().replace(/:$/, "")) === importer);
    }
    if (file === "bun.lock") return Boolean(readBunLock(text).workspaces?.[importer]);
    if (file === "bun.lockb") return readBunLockb(text).packages.some((p) => p.workspace === importer);
    if (file === "package-lock.json" || file === "npm-shrinkwrap.json") {
      return Boolean((JSON.parse(text) as { packages?: Record<string, unknown> }).packages?.[importer]);
    }
  } catch {
    // Malformed: not a member list we can trust.
  }
  return false;
}

/** Reads one lockfile by its file name. `importer` is the manifest's directory relative to the lockfile's. */
export function parseLockfile(file: string, text: string, importer = "."): LockedVersions | undefined {
  try {
    switch (file) {
      case "package-lock.json":
      case "npm-shrinkwrap.json":
        return byName(parsePackageLock(text, importer));
      case "pnpm-lock.yaml":
        return byName(parsePnpmLock(text, importer));
      case "yarn.lock":
        return parseYarnLock(text);
      case "bun.lock":
        return byName(parseBunLock(text, importer));
      case "bun.lockb":
        return byName(parseBunLockb(text, importer));
      case "poetry.lock":
      case "uv.lock":
        return byName(parsePythonLock(text), pypiKey);
      case "Pipfile.lock":
        return byName(parsePipfileLock(text), pypiKey);
      case "Cargo.lock":
        return byName(parseCargoLock(text));
      case "Gemfile.lock":
        return byName(parseGemfileLock(text));
      case "packages.lock.json":
        return byName(parseNugetLock(text), (n) => n.toLowerCase());
      case "composer.lock":
      case "mix.lock": {
        const graph = lockGraph(file, text)!;
        return byName(new Map([...graph.nodes.values()].map((n) => [n.name, n.version])), file === "composer.lock" ? (n) => n.toLowerCase() : undefined);
      }
      case "gradle.lockfile":
        return byName(new Map(gradleLock(text).map((e) => [e.name, e.version])));
      case "pubspec.lock":
        return byName(parsePubspecLock(text));
      case "Package.resolved":
        return byName(parsePackageResolved(text), swiftKey);
    }
  } catch {
    // Malformed: fall back to the declared ranges.
  }
  return undefined;
}

const pypiKey = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

function byName(versions: Map<string, string>, key = (n: string) => n): LockedVersions | undefined {
  if (versions.size === 0) return undefined;
  return (name) => versions.get(key(name));
}

/** package-lock.json v2/v3 (`packages`), or v1 (`dependencies`). Only the importer's own direct installs. */
export function parsePackageLock(text: string, importer = "."): Map<string, string> {
  const lock = JSON.parse(text) as {
    packages?: Record<string, { version?: string }>;
    dependencies?: Record<string, { version?: string }>;
  };
  const versions = new Map<string, string>();
  const prefixes = importer === "." ? ["node_modules/"] : [`${importer}/node_modules/`, "node_modules/"];
  if (lock.packages) {
    // A workspace package's own node_modules wins over the hoisted copy at the root.
    for (const prefix of [...prefixes].reverse()) {
      for (const [key, value] of Object.entries(lock.packages)) {
        if (!key.startsWith(prefix) || !value.version) continue;
        const name = key.slice(prefix.length);
        if (!name.includes("/node_modules/")) versions.set(name, value.version);
      }
    }
  } else if (lock.dependencies) {
    for (const [name, value] of Object.entries(lock.dependencies)) if (value.version) versions.set(name, value.version);
  }
  return versions;
}

const unquote = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, "$2");
const indentOf = (line: string) => line.length - line.trimStart().length;

/** `18.2.0(react@18.2.0)` (v6+) or `18.2.0_react@18.2.0` (v5) → `18.2.0`. Links and paths aren't versions. */
function pnpmVersion(raw: string): string | undefined {
  const v = unquote(raw).replace(/\(.*$/, "").replace(/_.*$/, "");
  return /^\d+\.\d+\.\d+/.test(v) ? v : undefined;
}

const PNPM_SECTIONS = new Set(["dependencies:", "devDependencies:", "optionalDependencies:"]);

/**
 * pnpm-lock.yaml, v5 to v9: the importer's direct dependencies, from `importers.<dir>` in workspaces or the
 * top-level dependency sections otherwise. Entries are either `name: version` or `name:` with `version:` below.
 */
export function parsePnpmLock(text: string, importer = "."): Map<string, string> {
  const versions = new Map<string, string>();
  for (const [name, raw] of pnpmImporter(text, importer)) {
    const version = pnpmVersion(raw);
    if (version) versions.set(name, version);
  }
  return versions;
}

/** The importer's direct dependencies in pnpm-lock.yaml, each with its version as written (peers and all). */
function pnpmImporter(text: string, importer: string): Map<string, string> {
  const lines = text.split("\n");
  const versions = new Map<string, string>();
  const hasImporters = lines.some((l) => l === "importers:");

  // The indent the dependency sections sit at, and where the block they belong to starts and ends.
  let base = 0;
  let start = 0;
  let end = lines.length;
  if (hasImporters) {
    const at = lines.findIndex((l, i) => indentOf(l) === 2 && unquote(l.trim().replace(/:$/, "")) === importer && lines.slice(0, i).includes("importers:"));
    if (at === -1) return versions;
    base = 4;
    start = at + 1;
    const next = lines.findIndex((l, i) => i > at && l.trim() && indentOf(l) <= 2);
    end = next === -1 ? lines.length : next;
  }

  let inSection = false;
  for (let i = start; i < end; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = indentOf(line);
    if (indent === base) {
      inSection = PNPM_SECTIONS.has(line.trim());
      continue;
    }
    if (indent < base) {
      inSection = false;
      continue;
    }
    if (!inSection || indent !== base + 2) continue;
    const m = /^((?:'[^']+'|"[^"]+"|[^:\s]+)):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const name = unquote(m[1]!);
    let raw = m[2]!;
    if (!raw) {
      // `name:` then `specifier:` and `version:` one level deeper.
      for (let j = i + 1; j < end && indentOf(lines[j]!) > indent; j++) {
        const v = /^version:\s*(.+)$/.exec(lines[j]!.trim());
        if (v) raw = v[1]!;
      }
    }
    if (raw) versions.set(name, unquote(raw));
  }
  return versions;
}

/**
 * yarn.lock, classic (`"a@^1", a@^1.2:` then `version "1.2.3"`) or Berry (`"a@npm:^1":` then `version: 1.2.3`).
 * Looks a dependency up by the range it declares, else by name when only one version is installed.
 */
export function parseYarnLock(text: string): LockedVersions | undefined {
  const byRange = new Map<string, string>();
  const byNameAll = new Map<string, Set<string>>();
  let specs: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!line.startsWith(" ") && line.trimEnd().endsWith(":")) {
      specs = line
        .trimEnd()
        .slice(0, -1)
        .split(/,\s*/)
        .map(unquote)
        .filter((s) => s !== "__metadata");
      continue;
    }
    const v = /^\s+version:?\s+"?([^"\s]+)"?\s*$/.exec(line);
    if (!v || !specs.length) continue;
    for (const spec of specs) {
      const at = spec.lastIndexOf("@");
      if (at <= 0) continue;
      const name = spec.slice(0, at);
      const range = spec.slice(at + 1).replace(/^npm:/, "");
      byRange.set(`${name}@${range}`, v[1]!);
      byNameAll.set(name, (byNameAll.get(name) ?? new Set()).add(v[1]!));
    }
    specs = [];
  }
  if (byRange.size === 0) return undefined;
  return (name, range) => {
    const exact = byRange.get(`${name}@${range}`);
    if (exact) return exact;
    const all = byNameAll.get(name);
    return all?.size === 1 ? [...all][0] : undefined;
  };
}

/** poetry.lock and uv.lock: `[[package]]` tables with `name` and `version`. */
export function parsePythonLock(text: string): Map<string, string> {
  const versions = new Map<string, string>();
  let name: string | undefined;
  let inPackage = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inPackage = line === "[[package]]";
      name = undefined;
      continue;
    }
    if (!inPackage) continue;
    const m = /^(name|version)\s*=\s*"([^"]+)"/.exec(line);
    if (!m) continue;
    if (m[1] === "name") name = pypiKey(m[2]!);
    else if (name && !versions.has(name)) versions.set(name, m[2]!);
  }
  return versions;
}

/** Pipfile.lock: `default` and `develop`, each `{ name: { version: "==1.2.3" } }`. */
export function parsePipfileLock(text: string): Map<string, string> {
  const lock = JSON.parse(text) as Record<string, Record<string, { version?: string }>>;
  const versions = new Map<string, string>();
  for (const section of ["default", "develop"]) {
    for (const [name, value] of Object.entries(lock[section] ?? {})) {
      const v = value.version?.replace(/^==/, "");
      if (v) versions.set(pypiKey(name), v);
    }
  }
  return versions;
}

/** Cargo.lock: `[[package]]` tables. A crate locked at two versions keeps the first, usually the direct one. */
export function parseCargoLock(text: string): Map<string, string> {
  const versions = new Map<string, string>();
  let name: string | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      name = undefined;
      continue;
    }
    const m = /^(name|version)\s*=\s*"([^"]+)"/.exec(line);
    if (!m) continue;
    if (m[1] === "name") name = m[2]!;
    else if (name && !versions.has(name)) versions.set(name, m[2]!);
  }
  return versions;
}

/** Gemfile.lock: the `GEM` section's `specs:`, each gem four spaces in as `name (1.2.3)` (platform suffixes dropped). */
export function parseGemfileLock(text: string): Map<string, string> {
  const versions = new Map<string, string>();
  let inSpecs = false;
  for (const line of text.split("\n")) {
    if (/^\S/.test(line)) {
      inSpecs = false;
      continue;
    }
    if (line.trim() === "specs:") {
      inSpecs = true;
      continue;
    }
    const m = inSpecs && /^ {4}([^\s(]+) \(([^)]+)\)$/.exec(line);
    if (m && !versions.has(m[1]!)) versions.set(m[1]!, m[2]!.replace(/-(x86|arm|aarch|universal|java|x64|mingw).*$/, ""));
  }
  return versions;
}

/** NuGet's packages.lock.json: every target framework's direct and transitive packages, by lower-case id. */
export function parseNugetLock(text: string): Map<string, string> {
  const lock = JSON.parse(text) as { dependencies?: Record<string, Record<string, { resolved?: string }>> };
  const versions = new Map<string, string>();
  for (const framework of Object.values(lock.dependencies ?? {})) {
    for (const [name, value] of Object.entries(framework)) {
      if (value.resolved && !versions.has(name.toLowerCase())) versions.set(name.toLowerCase(), value.resolved);
    }
  }
  return versions;
}

/** pubspec.lock: `packages:`, each two spaces in, with its `version:` and `source:` four in. Only hosted packages. */
export function parsePubspecLock(text: string): Map<string, string> {
  const versions = new Map<string, string>();
  let name: string | undefined;
  let version: string | undefined;
  let hosted = false;
  const flush = () => {
    if (name && version && hosted) versions.set(name, version);
    name = version = undefined;
    hosted = false;
  };
  let inPackages = false;
  for (const line of text.split("\n")) {
    if (/^\S/.test(line)) {
      flush();
      inPackages = line.trim() === "packages:";
      continue;
    }
    if (!inPackages) continue;
    const pkg = /^ {2}([\w]+):\s*$/.exec(line);
    if (pkg) {
      flush();
      name = pkg[1]!;
      continue;
    }
    const field = /^ {4}(version|source):\s*"?([^"\s]+)"?/.exec(line);
    if (field?.[1] === "version") version = field[2]!;
    else if (field?.[1] === "source") hosted = field[2] === "hosted";
  }
  flush();
  return versions;
}

/** A Swift package's repository URL as OSV names it: `https://github.com/vapor/vapor.git` → `github.com/vapor/vapor`. */
export function swiftKey(url: string): string {
  const bare = url
    .trim()
    .replace(/^git@([^:]+):/, "$1/")
    .replace(/^[a-z+]+:\/\/(?:[^@/]+@)?/i, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  const slash = bare.indexOf("/");
  return slash === -1 ? bare.toLowerCase() : `${bare.slice(0, slash).toLowerCase()}${bare.slice(slash)}`;
}

/** Package.resolved, version 1 (`object.pins` with `repositoryURL`) or 2 and 3 (`pins` with `location`). Tagged pins only. */
export function parsePackageResolved(text: string): Map<string, string> {
  type Pin = { repositoryURL?: string; location?: string; state?: { version?: string | null } };
  const doc = JSON.parse(text) as { pins?: Pin[]; object?: { pins?: Pin[] } };
  const versions = new Map<string, string>();
  for (const pin of doc.pins ?? doc.object?.pins ?? []) {
    const url = pin.location ?? pin.repositoryURL;
    if (url && pin.state?.version) versions.set(swiftKey(url), pin.state.version);
  }
  return versions;
}

interface BunLock {
  workspaces?: Record<string, { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }>;
  /** `"chokidar/braces": ["braces@3.0.3", "", { "dependencies": { … } }, "sha512-…"]`: a copy nested under its parent's key. */
  packages?: Record<string, [string, string?, { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string> }?, ...unknown[]]>;
}

/** bun.lock is JSON with trailing commas. */
const readBunLock = (text: string) => JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) as BunLock;

/** `braces@3.0.3` → braces, 3.0.3; an alias (`a@npm:b@1.0.0`) names the real package. Workspace and git ones aren't installs. */
function bunSpec(spec: string): { name: string; version: string } | undefined {
  const real = spec.includes("@npm:") ? spec.slice(spec.indexOf("@npm:") + 5) : spec;
  const at = real.lastIndexOf("@");
  if (at <= 0) return undefined;
  const version = real.slice(at + 1);
  return /^\d/.test(version) ? { name: real.slice(0, at), version } : undefined;
}

/** `vite/@types/node` → `vite`: the key a package nested under `key` is looked up from next. Scoped names are two segments. */
function bunParent(key: string): string | undefined {
  if (key === "") return undefined;
  const parts = key.split("/");
  const last = parts.at(-2)?.startsWith("@") ? 2 : 1;
  return parts.slice(0, -last).join("/");
}

/** The bun.lock key `name` resolves to from `from`, as Bun looks it up: nested under `from`, then each parent, then hoisted. */
function bunResolve(pkgs: NonNullable<BunLock["packages"]>, name: string, from: string): string | undefined {
  for (let at: string | undefined = from; at !== undefined; at = bunParent(at)) {
    const key = at ? `${at}/${name}` : name;
    if (pkgs[key]) return key;
  }
  return undefined;
}

/** The importer's own entry and key: its workspace, and its package's key (`a` for `a@workspace:packages/a`). */
function bunImporter(lock: BunLock, importer: string) {
  const ws = lock.workspaces?.[importer === "." ? "" : importer];
  const own = importer === "." ? "" : (Object.entries(lock.packages ?? {}).find(([, v]) => v[0] === `${ws?.name}@workspace:${importer}`)?.[0] ?? "");
  return { ws, own };
}

/** bun.lock (Bun 1.2 and later, the text one): the importer's direct installs. */
export function parseBunLock(text: string, importer = "."): Map<string, string> {
  const lock = readBunLock(text);
  const pkgs = lock.packages ?? {};
  const { ws, own } = bunImporter(lock, importer);
  const versions = new Map<string, string>();
  for (const name of Object.keys({ ...ws?.dependencies, ...ws?.devDependencies, ...ws?.optionalDependencies })) {
    const key = bunResolve(pkgs, name, own);
    const spec = key ? bunSpec(pkgs[key]![0]) : undefined;
    if (spec) versions.set(name, spec.version);
  }
  return versions;
}

/** bun.lock's packages reached from the importer's dependencies, each resolved as Bun nests them. */
export function bunLockTree(text: string, importer = ".", only: (name: string) => boolean = () => true): InstalledPackage[] {
  const lock = readBunLock(text);
  const pkgs = lock.packages ?? {};
  const { ws, own } = bunImporter(lock, importer);
  const lines = new Map<string, number>();
  text.split("\n").forEach((l, i) => {
    const m = /^ {4}"([^"]+)": \[/.exec(l);
    if (m) lines.set(m[1]!, i + 1);
  });
  const roots = Object.keys({ ...ws?.dependencies, ...ws?.devDependencies, ...ws?.optionalDependencies })
    .filter(only)
    .map((n) => bunResolve(pkgs, n, own))
    .filter((k): k is string => Boolean(k));
  return walk(
    roots,
    (key) => {
      const meta = pkgs[key]?.[2];
      const names = Object.keys({ ...meta?.dependencies, ...meta?.optionalDependencies, ...meta?.peerDependencies });
      return names.map((n) => bunResolve(pkgs, n, key)).filter((k): k is string => Boolean(k));
    },
    (key) => {
      const spec = pkgs[key] && bunSpec(pkgs[key][0]);
      return spec && { ...spec, line: lines.get(key) };
    },
  );
}

/**
 * bun.lockb, the binary lockfile Bun wrote before 1.2 (format v2), read as latin1 so each byte is one character.
 * Each package's fields are stored as arrays, in the order Bun's `Lockfile.Package` declares them, then the shared
 * buffers: what each dependency resolved to (`resolutions`), the dependencies, and the strings.
 */
interface BunLockb {
  packages: { name: string; version?: string; workspace?: string; deps: { name: string; id: number }[] }[];
}

const BUN_LOCKB_HEADER = "#!/usr/bin/env bun\nbun-lockfile-format-v0\n";
/** Bytes per package: name 8, name_hash 8, resolution 64, dependencies 8, resolutions 8, meta 88, bin 20, scripts 49. */
const BUN_LOCKB_PACKAGE = 253;
/** A dependency's behavior bits are unused, normal, optional, dev, peer, workspace: any of the middle four installs it. */
const BUN_INSTALLED = 0b11110;

function readBunLockb(text: string): BunLockb {
  const b = Buffer.from(text, "latin1");
  if (b.subarray(0, BUN_LOCKB_HEADER.length).toString("latin1") !== BUN_LOCKB_HEADER) throw new Error("not a bun.lockb");
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u32 = (at: number) => view.getUint32(at, true);
  const u64 = (at: number) => Number(view.getBigUint64(at, true));
  let at = BUN_LOCKB_HEADER.length;
  if (u32(at) !== 2) throw new Error("unknown bun.lockb format");
  at += 4 + 32 + 8; // format, meta hash, total size
  const count = u64(at);
  const [begin, end] = [u64(at + 24), u64(at + 32)];
  if (end - begin !== count * BUN_LOCKB_PACKAGE) throw new Error("unknown bun.lockb package layout");
  // trees, hoisted_dependencies, resolutions, dependencies, extern_strings, string_bytes: each [start, end] then its bytes.
  const buffers: [number, number][] = [];
  for (let next = end, i = 0; i < 6; i++) {
    buffers.push([u64(next), u64(next + 8)]);
    next = buffers[i]![1];
  }
  const [, , resolutions, dependencies, , strings] = buffers as [number, number][] & { length: 6 };
  // Up to 8 bytes inline, else an offset and length into the string buffer, marked by the top bit.
  const str = (o: number) => {
    if ((b[o + 7]! & 0x80) === 0) {
      const zero = b.subarray(o, o + 8).indexOf(0);
      return b.subarray(o, zero < 0 ? o + 8 : o + zero).toString("utf8");
    }
    const off = strings![0] + u32(o);
    return b.subarray(off, off + (u32(o + 4) & 0x7fffffff)).toString("utf8");
  };
  const RESOLUTION = begin + count * 16;
  const DEPS = RESOLUTION + count * 64;
  const RESOLVED = DEPS + count * 8;
  const packages: BunLockb["packages"] = [];
  for (let i = 0; i < count; i++) {
    const r = RESOLUTION + i * 64;
    const tag = b[r]!;
    let version: string | undefined;
    // npm: the URL, then major, minor, patch, padding, and the pre-release and build tags.
    if (tag === 2) {
      const pre = str(r + 32);
      const build = str(r + 48);
      version = `${u32(r + 16)}.${u32(r + 20)}.${u32(r + 24)}${pre ? `-${pre}` : ""}${build ? `+${build}` : ""}`;
    }
    const [depOff, depLen] = [u32(DEPS + i * 8), u32(DEPS + i * 8 + 4)];
    const [resOff, resLen] = [u32(RESOLVED + i * 8), u32(RESOLVED + i * 8 + 4)];
    const deps: { name: string; id: number }[] = [];
    for (let j = 0; j < Math.min(depLen, resLen); j++) {
      const id = u32(resolutions![0] + (resOff + j) * 4);
      const dep = dependencies![0] + (depOff + j) * 26;
      // The root lists each workspace package as a dependency with only the workspace bit set: not an install.
      if (id < count && b[dep + 16]! & BUN_INSTALLED) deps.push({ name: str(dep), id });
    }
    packages.push({ name: str(begin + i * 8), ...(version && { version }), ...(tag === 72 && { workspace: str(r + 8) }), deps });
  }
  return { packages };
}

/** The package an importer is in bun.lockb: the root for `.`, else the workspace package at that path. */
const bunLockbImporter = (lock: BunLockb, importer: string) =>
  importer === "." ? 0 : lock.packages.findIndex((p) => p.workspace === importer);

/** bun.lockb: the importer's direct installs. */
export function parseBunLockb(text: string, importer = "."): Map<string, string> {
  const lock = readBunLockb(text);
  const own = lock.packages[bunLockbImporter(lock, importer)];
  return new Map((own?.deps ?? []).flatMap((d) => (lock.packages[d.id]?.version ? [[d.name, lock.packages[d.id]!.version!] as const] : [])));
}

/** bun.lockb's packages reached from the importer's dependencies, each as Bun resolved it. */
export function bunLockbTree(text: string, importer = ".", only: (name: string) => boolean = () => true): InstalledPackage[] {
  const lock = readBunLockb(text);
  const own = lock.packages[bunLockbImporter(lock, importer)];
  const roots = (own?.deps ?? []).filter((d) => only(d.name)).map((d) => String(d.id));
  return walk(
    roots,
    (id) => lock.packages[Number(id)]!.deps.map((d) => String(d.id)),
    (id) => {
      const p = lock.packages[Number(id)];
      return p?.version ? { name: p.name, version: p.version } : p && { name: p.name };
    },
  );
}

/** gradle.lockfile: `group:artifact:version=compileClasspath,runtimeClasspath`, one line per module the build resolves. */
function gradleLock(text: string): { name: string; version: string; line: number; dev: boolean }[] {
  const out: { name: string; version: string; line: number; dev: boolean }[] = [];
  text.split("\n").forEach((line, i) => {
    const m = /^([\w.-]+:[\w.-]+):([^=\s]+)=(.*)$/.exec(line.trim());
    // Only the test classpaths (testRuntimeClasspath, debugAndroidTestCompileClasspath): never in what ships.
    if (m) out.push({ name: m[1]!, version: m[2]!, line: i + 1, dev: m[3]!.split(",").every((c) => /test/i.test(c)) });
  });
  return out;
}

/**
 * The packages a lockfile installs besides the manifest's `declared` ones, from a lockfile that lists versions but not
 * what needs what: pubspec.lock, Package.resolved, gradle.lockfile and Pipfile.lock. Each is pulled in by something
 * the lockfile doesn't name (`via: []`).
 */
export function flatPackages(file: string, text: string, declared: string[], ecosystem: Ecosystem): InstalledPackage[] {
  const key = ecosystem === "pypi" ? pypiKey : ecosystem === "swift" ? swiftKey : (n: string) => n.toLowerCase();
  const mine = new Set(declared.map(key));
  let entries: { name: string; version: string; line?: number; dev?: boolean }[] = [];
  if (file === "gradle.lockfile") entries = gradleLock(text);
  else if (file === "pubspec.lock") entries = [...parsePubspecLock(text)].map(([name, version]) => ({ name, version }));
  else if (file === "Package.resolved") entries = [...parsePackageResolved(text)].map(([name, version]) => ({ name, version }));
  else if (file === "Pipfile.lock") {
    const lock = JSON.parse(text) as Record<string, Record<string, { version?: string }> | undefined>;
    const runtime = new Set(Object.keys(lock.default ?? {}).map(pypiKey));
    for (const section of ["default", "develop"]) {
      for (const [name, value] of Object.entries(lock[section] ?? {})) {
        const version = value.version?.replace(/^==/, "");
        if (version && !(section === "develop" && runtime.has(pypiKey(name)))) entries.push({ name: pypiKey(name), version, dev: section === "develop" });
      }
    }
  }
  const lines = text.split("\n");
  return entries
    .filter((e) => !mine.has(key(e.name)))
    .map((e) => {
      const find = (test: (l: string) => boolean) => lines.findIndex(test) + 1;
      // pubspec.lock's `  name:`, Pipfile.lock's `"name": {`, Package.resolved's location URL.
      const line = e.line ?? (find((l) => l.trim() === `${e.name}:`) || find((l) => l.includes(`"${e.name}"`)) || find((l) => l.includes(e.name)));
      return { name: e.name, version: e.version, via: [], ...(line > 0 && { line }), ...(e.dev && { dev: true }) };
    });
}
