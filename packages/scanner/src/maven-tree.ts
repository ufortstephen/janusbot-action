import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { cached, defaultCache, type LookupCache } from "./cache.ts";
import type { Dependency } from "./types.ts";

/*
 * Maven and Gradle builds without a lockfile: what they install for other packages, worked out the way the build tool
 * does, from the POMs on Maven Central. Each POM's parents, properties, dependencyManagement and imported BOMs are
 * merged into its effective model; the tree then follows compile and runtime dependencies, drops optional ones, test
 * and provided scopes and exclusions, and settles each package on one version: the nearest for Maven, the highest
 * for Gradle. Profiles a POM turns on are merged in first. Gradle reads a library's Gradle Module Metadata (its
 * `.module` file) over its POM when it publishes one: the runtime variant's dependencies, its constraints and the
 * platforms it imports. Builds with a gradle.lockfile are read from it instead.
 */

export interface MavenTreeOptions {
  /** Swappable for tests. */
  fetch?: typeof fetch;
  /** Where POMs are kept between scans. Defaults to an in-memory cache unless `fetch` is swapped. */
  cache?: LookupCache;
  timeoutMs?: number;
  /** Most POMs to download in one scan; the tree stops growing past it. */
  limit?: number;
  concurrency?: number;
  repository?: string;
}

const CENTRAL = "https://repo1.maven.org/maven2";
/** A released POM never changes. */
const POM_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Scopes a dependency's own dependencies in these don't reach the projects that use it. */
const NOT_INHERITED = new Set(["test", "provided", "system", "import"]);

interface XmlNode {
  name: string;
  children: XmlNode[];
  text: string;
  at: number;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITIES[e]!);

/** The `<project>` element of a POM, as a tree of elements and their text. Attributes and namespaces are dropped. */
export function parseXml(xml: string): XmlNode | undefined {
  const root: XmlNode = { name: "#root", children: [], text: "", at: 0 };
  const stack = [root];
  const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<(\/?)(?:[\w.-]+:)?([\w.-]+)(?:\s[^>]*?)?(\/?)>|([^<]+)/g;
  for (const m of xml.matchAll(tokens)) {
    const top = stack[stack.length - 1]!;
    if (m[1] !== undefined) top.text += m[1];
    else if (m[3] && m[2]) {
      const open = stack.findLastIndex((n) => n.name === m[3]);
      if (open > 0) stack.length = open;
    } else if (m[3]) {
      const node: XmlNode = { name: m[3], children: [], text: "", at: m.index! };
      top.children.push(node);
      if (!m[4]) stack.push(node);
    } else if (m[5] !== undefined) top.text += m[5];
  }
  return root.children.find((c) => c.name === "project");
}

const kid = (n: XmlNode | undefined, name: string) => n?.children.find((c) => c.name === name);
const kids = (n: XmlNode | undefined, name: string) => n?.children.filter((c) => c.name === name) ?? [];
const val = (n: XmlNode | undefined, name: string) => {
  const t = kid(n, name)?.text.trim();
  return t ? decode(t) : undefined;
};

interface PomDep {
  group: string;
  artifact: string;
  version?: string;
  scope?: string;
  type?: string;
  optional?: boolean;
  /** `group:artifact`, either part `*`. */
  exclusions: string[];
  /** Offset in the POM's text, for the line it's on. */
  at?: number;
  /** A Gradle platform (a BOM): what it brings is the versions it constrains. */
  platform?: boolean;
}

/** When a profile turns on. Several conditions must all hold, as in Maven 3.2.2 and later. */
interface Activation {
  activeByDefault: boolean;
  jdk?: string;
  os?: Record<string, string>;
  property?: { name: string; value?: string };
  file?: { exists?: string; missing?: string };
  /** A condition this doesn't read, e.g. `<packaging>`: the profile is left off. */
  unknown?: boolean;
}

interface PomBody {
  properties: Record<string, string>;
  managed: PomDep[];
  deps: PomDep[];
}

interface Profile extends PomBody {
  activation: Activation;
}

interface RawPom {
  group?: string;
  artifact: string;
  version?: string;
  packaging?: string;
  parent?: { group: string; artifact: string; version: string };
  properties: Record<string, string>;
  managed: PomDep[];
  deps: PomDep[];
  profiles: Profile[];
  /** Published with a Gradle `.module` file, which Gradle reads instead. */
  gradleMetadata?: boolean;
}

function readDep(d: XmlNode): PomDep | undefined {
  const group = val(d, "groupId");
  const artifact = val(d, "artifactId");
  if (!group || !artifact) return undefined;
  const exclusions = kids(kid(d, "exclusions"), "exclusion").flatMap((e) => {
    const g = val(e, "groupId");
    const a = val(e, "artifactId");
    return g && a ? [`${g}:${a}`] : [];
  });
  const version = val(d, "version");
  const scope = val(d, "scope");
  const type = val(d, "type");
  return { group, artifact, ...(version && { version }), ...(scope && { scope }), ...(type && { type }), ...(val(d, "optional") === "true" && { optional: true }), exclusions, at: d.at };
}

/** The properties, dependencyManagement and dependencies of a `<project>` or a `<profile>`. */
function readBody(n: XmlNode): PomBody {
  const properties: Record<string, string> = {};
  for (const prop of kid(n, "properties")?.children ?? []) properties[prop.name] = decode(prop.text.trim());
  const list = (of: XmlNode | undefined) => kids(kid(of, "dependencies"), "dependency").flatMap((d) => readDep(d) ?? []);
  return { properties, managed: list(kid(n, "dependencyManagement")), deps: list(n) };
}

function readActivation(n: XmlNode | undefined): Activation {
  const activation: Activation = { activeByDefault: val(n, "activeByDefault") === "true" };
  for (const c of n?.children ?? []) {
    if (c.name === "activeByDefault") continue;
    if (c.name === "jdk" && val(n, "jdk")) activation.jdk = val(n, "jdk");
    else if (c.name === "os") activation.os = Object.fromEntries(c.children.map((o) => [o.name, decode(o.text.trim()).toLowerCase()]));
    else if (c.name === "property" && val(c, "name")) activation.property = { name: val(c, "name")!, ...(val(c, "value") !== undefined && { value: val(c, "value") }) };
    else if (c.name === "file") activation.file = { ...(val(c, "exists") && { exists: val(c, "exists") }), ...(val(c, "missing") && { missing: val(c, "missing") }) };
    else activation.unknown = true;
  }
  return activation;
}

export function readPom(xml: string): RawPom | undefined {
  const project = parseXml(xml);
  const artifact = val(project, "artifactId");
  if (!project || !artifact) return undefined;
  const p = kid(project, "parent");
  const parent = p && val(p, "groupId") && val(p, "artifactId") && val(p, "version") ? { group: val(p, "groupId")!, artifact: val(p, "artifactId")!, version: val(p, "version")! } : undefined;
  const group = val(project, "groupId");
  const version = val(project, "version");
  const packaging = val(project, "packaging");
  return {
    artifact,
    ...(group && { group }),
    ...(version && { version }),
    ...(packaging && { packaging }),
    ...(parent && { parent }),
    ...readBody(project),
    profiles: kids(kid(project, "profiles"), "profile").map((pr) => ({ activation: readActivation(kid(pr, "activation")), ...readBody(pr) })),
    ...(xml.includes("published-with-gradle-metadata") && { gradleMetadata: true }),
  };
}

/**
 * What profile activation is checked against. Maven: the Java version the build targets, a Linux CI machine, no `-D`
 * or `-P` flags, and for the repository's own POMs, its files. Gradle only honours `activeByDefault` and a property's
 * absence (`!name`).
 */
export interface ProfileEnv {
  /** As `java.version` reads, e.g. `21.0.0` or `1.8.0`. */
  jdk: string;
  gradle?: boolean;
  /** Whether a path, relative to the POM's directory, exists. Unset for POMs from Maven Central. */
  exists?: (path: string) => boolean;
}

const negatable = (cond: string, test: (c: string) => boolean) => (cond.startsWith("!") ? !test(cond.slice(1).trim()) : test(cond));

/** Whether a version falls in a Maven range list such as `[1.8,11),[17,)`. */
function inRanges(spec: string, v: string): boolean {
  return [...spec.matchAll(/([[(])([^,\])]*)(,?)([^\])]*)([\])])/g)].some(([, open, lo, comma, hi, close]) => {
    if (!comma) return compareMavenVersions(v, lo!.trim()) === 0;
    const above = !lo!.trim() || (open === "[" ? compareMavenVersions(v, lo!.trim()) >= 0 : compareMavenVersions(v, lo!.trim()) > 0);
    const below = !hi!.trim() || (close === "]" ? compareMavenVersions(v, hi!.trim()) <= 0 : compareMavenVersions(v, hi!.trim()) < 0);
    return above && below;
  });
}

const LINUX: Record<string, string> = { name: "linux", family: "unix", arch: "amd64" };

/** Whether a profile's own conditions turn it on; `activeByDefault` is settled across the POM's profiles. */
function activated(a: Activation, env: ProfileEnv): boolean {
  const checks: boolean[] = [];
  if (a.property) {
    const { name, value } = a.property;
    const system: Record<string, string> = { "java.version": env.jdk };
    if (name.startsWith("!")) checks.push(system[name.slice(1)] === undefined);
    else if (env.gradle) checks.push(false);
    else if (value === undefined) checks.push(system[name] !== undefined);
    else checks.push(negatable(value, (v) => system[name] === v));
  }
  if (!env.gradle) {
    if (a.jdk) checks.push(negatable(a.jdk.trim(), (c) => (/^[[(]/.test(c) ? inRanges(c, env.jdk) : env.jdk.startsWith(c))));
    if (a.os) checks.push(Object.entries(a.os).every(([k, cond]) => negatable(cond, (c) => LINUX[k] === c)));
    if (a.file) {
      const path = (p: string) => (p.includes("${") ? p.replace(/\$\{(project\.)?basedir\}\/?/g, "") : p);
      const ok = (p: string) => !path(p).includes("${") && !!env.exists;
      if (a.file.exists) checks.push(ok(a.file.exists) && env.exists!(path(a.file.exists)));
      if (a.file.missing) checks.push(ok(a.file.missing) && !env.exists!(path(a.file.missing)));
    }
  } else if (a.jdk || a.os || a.file) checks.push(false);
  return checks.length > 0 && !a.unknown && checks.every(Boolean);
}

/** The POM with the profiles that turn on merged in: their properties, managed versions and dependencies win. */
export function withProfiles(raw: RawPom, env: ProfileEnv): RawPom {
  const on = raw.profiles.filter((p) => activated(p.activation, env));
  // Profiles active by default turn off when any other in the POM turns on.
  const chosen = on.length ? on : raw.profiles.filter((p) => p.activation.activeByDefault);
  if (!chosen.length) return raw;
  const merge = (base: PomDep[], extra: PomDep[]) => {
    const over = new Map(extra.map((d) => [ga(d), d]));
    const had = new Set(base.map(ga));
    return [...base.map((d) => over.get(ga(d)) ?? d), ...extra.filter((d) => !had.has(ga(d)))];
  };
  return chosen.reduce(
    (pom, p) => ({ ...pom, properties: { ...pom.properties, ...p.properties }, managed: merge(pom.managed, p.managed), deps: merge(pom.deps, p.deps) }),
    raw,
  );
}

/** The Java version a build's POMs target, as `java.version` reads on it. 21 when none says. */
export function targetJdk(poms: string[]): string {
  for (const text of poms) {
    const m = /<(?:maven\.compiler\.release|maven\.compiler\.source|java\.version|release)>\s*(1\.\d+|\d+)\s*</.exec(text);
    if (m) return /^1\./.test(m[1]!) ? `${m[1]}.0` : `${m[1]}.0.0`;
  }
  return "21.0.0";
}

/** A managed version, and the POM or imported BOM that sets it. */
interface Managed extends PomDep {
  owner: string;
}

interface Model {
  group: string;
  artifact: string;
  version: string;
  packaging: string;
  parent?: string;
  managed: Map<string, Managed>;
  /** With versions, scopes and exclusions filled in from `managed`. */
  deps: PomDep[];
  /** Gradle: versions this module asks for of packages it doesn't depend on itself. They count only once something else pulls the package in. */
  constraints?: PomDep[];
}

/** One variant of a Gradle `.module` file, kept to what the tree needs. */
interface GradleVariant {
  attributes: Record<string, unknown>;
  deps: PomDep[];
  constraints: PomDep[];
  /** Published as another module, e.g. a Kotlin Multiplatform library's `-jvm` artifact. */
  at?: { group: string; artifact: string; version: string };
}

/** The variants of a Gradle `.module` file. */
export function readModule(json: string): GradleVariant[] | undefined {
  type Ref = { group?: string; module?: string; version?: { strictly?: string; requires?: string; prefers?: string }; excludes?: { group?: string; module?: string }[]; attributes?: Record<string, unknown> };
  let doc: { variants?: { attributes?: Record<string, unknown>; dependencies?: Ref[]; dependencyConstraints?: Ref[]; "available-at"?: { group?: string; module?: string; version?: string } }[] };
  try {
    doc = JSON.parse(json);
  } catch {
    return undefined;
  }
  const dep = (d: Ref): PomDep[] => {
    const version = d.version?.strictly ?? d.version?.requires ?? d.version?.prefers;
    if (!d.group || !d.module) return [];
    const exclusions = (d.excludes ?? []).map((e) => `${e.group ?? "*"}:${e.module ?? "*"}`);
    return [{ group: d.group, artifact: d.module, ...(version && { version: softVersion(version) }), exclusions, ...(/platform/.test(String(d.attributes?.["org.gradle.category"] ?? "")) && { platform: true }) }];
  };
  return (doc.variants ?? []).map((v) => {
    const at = v["available-at"];
    return {
      attributes: v.attributes ?? {},
      deps: (v.dependencies ?? []).flatMap(dep),
      constraints: (v.dependencyConstraints ?? []).flatMap(dep),
      ...(at?.group && at.module && at.version && { at: { group: at.group, artifact: at.module, version: at.version } }),
    };
  });
}

/** The variant Gradle picks for a JVM project's runtime classpath: a library's, or a platform's, preferring the standard JVM over Android. */
function runtimeVariant(variants: GradleVariant[], platform: boolean): GradleVariant | undefined {
  let best: GradleVariant | undefined;
  let bestScore = 0;
  for (const v of variants) {
    const a = v.attributes;
    const category = String(a["org.gradle.category"] ?? "library");
    if (platform ? !/platform/.test(category) : category !== "library") continue;
    if (!/^(java|kotlin)-runtime/.test(String(a["org.gradle.usage"] ?? ""))) continue;
    const type = a["org.jetbrains.kotlin.platform.type"];
    if (type !== undefined && type !== "jvm" && type !== "androidJvm") continue;
    const score = (type === "androidJvm" ? 1 : 3) + (a["org.gradle.jvm.environment"] === "android" ? 0 : 1);
    if (score > bestScore) [best, bestScore] = [v, score];
  }
  return best;
}

const ga = (d: { group: string; artifact: string }) => `${d.group}:${d.artifact}`;

/** `${x}` references, from the merged properties, until none is left that can be filled. */
function interpolate(value: string | undefined, props: Record<string, string>): string | undefined {
  if (value === undefined) return undefined;
  let out = value;
  for (let pass = 0; pass < 10 && out.includes("${"); pass++) {
    const next = out.replace(/\$\{([^}]+)\}/g, (all, key: string) => props[key] ?? all);
    if (next === out) break;
    out = next;
  }
  return out.includes("${") ? undefined : out;
}

/** The version a declared version asks for: a range's pinned or lower bound (`[1.2,2)`), else as written. */
function softVersion(v: string | undefined): string | undefined {
  if (!v || !/^[[(]/.test(v)) return v;
  const exact = /^\[([^,\]]+)\]$/.exec(v);
  if (exact) return exact[1]!.trim();
  const lower = /^\[([^,]+),/.exec(v);
  return lower?.[1]!.trim() || undefined;
}

/** Downloads and merges POMs, each once per scan. The repository's own POMs are read from it first. */
class Poms {
  private raws = new Map<string, Promise<RawPom | undefined>>();
  private models = new Map<string, Promise<Model | undefined>>();
  private modules = new Map<string, Promise<GradleVariant[] | undefined>>();
  private fetched = 0;
  private local: Map<string, RawPom>;
  private options: MavenTreeOptions;
  private env: ProfileEnv;

  // Plain fields, not parameter properties: the GitHub Action runs this under Node's type stripping.
  constructor(local: Map<string, RawPom>, options: MavenTreeOptions, env: ProfileEnv) {
    this.local = local;
    this.options = options;
    this.env = env;
  }

  /** The repository's own POMs come with their profiles already applied. */
  raw(group: string, artifact: string, version: string): Promise<RawPom | undefined> {
    const own = this.local.get(`${group}:${artifact}`);
    if (own) return Promise.resolve(own);
    const key = `${group}:${artifact}:${version}`;
    let hit = this.raws.get(key);
    if (!hit) {
      hit = this.download(group, artifact, version, "pom", readPom).then((r) => r && withProfiles(r, this.env));
      this.raws.set(key, hit);
    }
    return hit;
  }

  private async download<T>(group: string, artifact: string, version: string, ext: "pom" | "module", read: (text: string) => T | undefined): Promise<T | undefined> {
    // Snapshots aren't on Central, and a version still holding `${` couldn't be filled in.
    if (/SNAPSHOT$|[${}]/.test(version)) return undefined;
    const get = this.options.fetch ?? fetch;
    const cache = this.options.cache ?? (this.options.fetch ? undefined : defaultCache);
    const url = `${this.options.repository ?? CENTRAL}/${group.replace(/\./g, "/")}/${artifact}/${version}/${artifact}-${version}.${ext}`;
    // v2: POMs keep their profiles and the Gradle metadata marker.
    return cached(cache, `maven-${ext}:v2:${group}:${artifact}:${version}`, POM_TTL_MS, async () => {
      if (this.fetched >= (this.options.limit ?? 800)) return undefined;
      this.fetched++;
      try {
        const res = await get(url, { signal: AbortSignal.timeout(this.options.timeoutMs ?? 8000) });
        return res.ok ? read(await res.text()) : undefined;
      } catch {
        return undefined;
      }
    });
  }

  /**
   * What Gradle reads for a package: the runtime variant of its `.module` file when it publishes one, else its POM.
   * A platform, or a BOM declared like a library, brings only the versions it constrains.
   */
  async gradle(group: string, artifact: string, version: string, platform: boolean): Promise<Model | undefined> {
    const [raw, model] = await Promise.all([this.raw(group, artifact, version), this.model(group, artifact, version)]);
    const base = { group, artifact, version, packaging: "jar", managed: new Map<string, Managed>(), deps: [] as PomDep[] };
    if (raw?.gradleMetadata) {
      const key = `${group}:${artifact}:${version}`;
      let hit = this.modules.get(key);
      if (!hit) {
        hit = this.download(group, artifact, version, "module", readModule);
        this.modules.set(key, hit);
      }
      const variants = await hit;
      const v = variants && (runtimeVariant(variants, platform) ?? (platform ? undefined : runtimeVariant(variants, true)));
      if (v?.at) return { ...base, deps: [{ ...v.at, exclusions: [] }] };
      if (v) return { ...base, deps: v.deps, constraints: v.constraints };
    }
    if (model && (platform || (model.packaging === "pom" && !model.deps.length))) return { ...base, constraints: [...model.managed.values()] };
    return model;
  }

  model(group: string, artifact: string, version: string): Promise<Model | undefined> {
    const key = `${group}:${artifact}:${version}`;
    let hit = this.models.get(key);
    if (!hit) {
      hit = this.raw(group, artifact, version).then((raw) => (raw ? this.effective(raw, 0) : undefined));
      this.models.set(key, hit);
    }
    return hit;
  }

  /** A POM with what it inherits from its parents and imports from BOMs, interpolated with the child's properties. */
  async effective(raw: RawPom, depth: number): Promise<Model | undefined> {
    // The POM, then its parent, grandparent and on up.
    const lineage = [raw];
    for (let p = raw.parent; p && lineage.length < 12; ) {
      const next = await this.raw(p.group, p.artifact, p.version);
      if (!next) break;
      lineage.push(next);
      p = next.parent;
    }
    const group = raw.group ?? raw.parent?.group;
    const version = raw.version ?? raw.parent?.version;
    if (!group || !version) return undefined;

    const props: Record<string, string> = {};
    for (const r of [...lineage].reverse()) Object.assign(props, r.properties);
    Object.assign(props, {
      "project.groupId": group,
      "project.artifactId": raw.artifact,
      "project.version": version,
      "pom.groupId": group,
      "pom.version": version,
      groupId: group,
      version,
      ...(raw.parent && { "project.parent.version": raw.parent.version, "project.parent.groupId": raw.parent.group, "parent.version": raw.parent.version }),
    });
    const fill = (d: PomDep): PomDep => ({
      ...d,
      group: interpolate(d.group, props) ?? d.group,
      artifact: interpolate(d.artifact, props) ?? d.artifact,
      version: softVersion(interpolate(d.version, props)),
      scope: interpolate(d.scope, props),
      type: interpolate(d.type, props),
    });

    // The nearest POM's entry wins, for managed versions and for dependencies alike.
    const managed = new Map<string, Managed>();
    const imports: PomDep[] = [];
    for (const r of lineage) {
      const owner = `${r.group ?? r.parent?.group}:${r.artifact}`;
      for (const m of r.managed.map(fill)) {
        if (m.scope === "import" && m.type === "pom") imports.push(m);
        else if (!managed.has(ga(m))) managed.set(ga(m), { ...m, owner });
      }
    }
    // BOMs fill in what nothing above set, in the order they're imported.
    if (depth < 6) {
      // Downloaded together (Spring Boot's imports forty), merged in order.
      const boms = await Promise.all(
        imports.map((bom) => (bom.version ? this.raw(bom.group, bom.artifact, bom.version).then((r) => (r ? this.effective(r, depth + 1) : undefined)) : undefined)),
      );
      boms.forEach((model, i) => {
        for (const [key, m] of model?.managed ?? []) if (!managed.has(key)) managed.set(key, { ...m, owner: ga(imports[i]!) });
      });
    }
    const deps = new Map<string, PomDep>();
    for (const r of lineage) {
      for (const d of r.deps.map(fill)) {
        if (deps.has(ga(d))) continue;
        const m = managed.get(ga(d));
        deps.set(ga(d), {
          ...d,
          version: d.version ?? m?.version,
          scope: d.scope ?? m?.scope,
          exclusions: [...d.exclusions, ...(m?.exclusions ?? [])],
          ...(r !== raw && { at: undefined }),
        });
      }
    }
    return {
      group,
      artifact: raw.artifact,
      version,
      packaging: raw.packaging ?? "jar",
      ...(raw.parent && { parent: `${raw.parent.group}:${raw.parent.artifact}` }),
      managed,
      deps: [...deps.values()],
    };
  }
}

/** The scope a dependency ends up in, from its parent's in the tree and its own (Maven's table). */
function combine(parent: string, own: string): string {
  if (parent === "compile") return own === "runtime" ? "runtime" : "compile";
  return parent;
}

const excludedBy = (exclusions: string[], d: PomDep) =>
  exclusions.some((e) => {
    const [g, a] = e.split(":");
    return (g === "*" || g === d.group) && (a === "*" || a === d.artifact);
  });

/** Maven's version order, near enough: numbers by value, and qualifiers alpha < beta < milestone < rc < snapshot < release < sp. */
export function compareMavenVersions(a: string, b: string): number {
  const ORDER = ["alpha", "beta", "milestone", "rc", "snapshot", "", "sp"];
  const ALIAS: Record<string, string> = { a: "alpha", b: "beta", m: "milestone", cr: "rc", ga: "", final: "", release: "" };
  // An unknown qualifier sorts after the known ones.
  const rank = (q: string) => {
    const i = ORDER.indexOf(ALIAS[q] ?? q);
    return i < 0 ? ORDER.length : i;
  };
  const parts = (v: string) => v.toLowerCase().split(/[.\-_]|(?<=\d)(?=[a-z])|(?<=[a-z])(?=\d)/).filter(Boolean);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    // A missing part is 0 next to a number and a release next to a qualifier.
    const p = x[i] ?? (/^\d+$/.test(y[i]!) ? "0" : "");
    const q = y[i] ?? (/^\d+$/.test(x[i]!) ? "0" : "");
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    let d: number;
    if (pn && qn) d = Number(p) - Number(q);
    // A number is newer than a qualifier: 1.0.1 > 1.0-rc1.
    else if (pn !== qn) d = pn ? 1 : -1;
    else d = rank(p) - rank(q) || (p < q ? -1 : p > q ? 1 : 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

interface Root {
  name: string;
  version: string;
  scope: string;
  manifest: string;
  line?: number;
  /** For a dependency whose version a parent or BOM sets: that parent or BOM. */
  via?: string[];
  exclusions?: string[];
}

interface Node {
  name: string;
  version: string;
  scope: string;
  via: string[];
  exclusions: string[];
  root: Root;
  dev: boolean;
  platform?: boolean;
}

/**
 * Every package the roots install, breadth first so the nearest copy of each is found first. `versionOf` picks the
 * version of each package as it's met; `managed` overrides the versions and scopes of every package below the roots.
 * Constraints a package carries only add to the versions asked for.
 */
async function walk(
  load: (group: string, artifact: string, version: string, platform: boolean) => Promise<Model | undefined>,
  roots: Root[],
  versionOf: (name: string, requested: string) => string,
  managed: Map<string, Managed> | undefined,
  concurrency: number,
): Promise<{ reached: Map<string, Node>; requested: Map<string, string[]> }> {
  const reached = new Map<string, Node>();
  const requested = new Map<string, string[]>();
  // What each package needs, whichever path reached it first, to tell what only tests need once the walk is done.
  const needs = new Map<string, Set<string>>();
  let level: Node[] = roots.map((r) => ({ name: r.name, version: r.version, scope: r.scope, via: [], exclusions: r.exclusions ?? [], root: r, dev: false }));
  for (let depth = 0; level.length && depth < 40; depth++) {
    const fresh: Node[] = [];
    for (const n of level) {
      if (reached.has(n.name)) continue;
      reached.set(n.name, n);
      fresh.push(n);
    }
    const models: (Model | undefined)[] = new Array(fresh.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, fresh.length) }, async () => {
        for (let i = next++; i < fresh.length; i = next++) {
          const [group, artifact] = fresh[i]!.name.split(":");
          models[i] = await load(group!, artifact!, fresh[i]!.version, !!fresh[i]!.platform);
        }
      }),
    );
    level = [];
    fresh.forEach((n, i) => {
      for (const c of models[i]?.constraints ?? []) if (c.version) requested.set(ga(c), [...(requested.get(ga(c)) ?? []), c.version]);
      for (const d of models[i]?.deps ?? []) {
        if (d.optional || NOT_INHERITED.has(d.scope ?? "compile") || excludedBy(n.exclusions, d)) continue;
        const name = ga(d);
        const m = managed?.get(name);
        const asked = m?.version ?? d.version;
        if (!asked) continue;
        requested.set(name, [...(requested.get(name) ?? []), asked]);
        needs.set(n.name, (needs.get(n.name) ?? new Set()).add(name));
        const scope = combine(n.scope, m?.scope && !NOT_INHERITED.has(m.scope) ? m.scope : (d.scope ?? "compile"));
        level.push({ name, version: versionOf(name, asked), scope, via: [...n.via, n.name], exclusions: [...n.exclusions, ...d.exclusions], root: n.root, dev: false, ...(d.platform && { platform: true }) });
      }
    });
  }
  // Only for tests unless something outside the test scope reaches it, as Maven widens a package's scope to the widest
  // path to it. One a test reaches first shows the nearest chain outside the tests instead.
  const runtime = new Map<string, string | undefined>();
  const queue: [string, string | undefined][] = roots.filter((r) => r.scope !== "test").map((r) => [r.name, undefined]);
  for (let item = queue.shift(); item; item = queue.shift()) {
    const [name, from] = item;
    if (runtime.has(name)) continue;
    runtime.set(name, from);
    for (const next of needs.get(name) ?? []) queue.push([next, name]);
  }
  for (const n of reached.values()) {
    n.dev = !runtime.has(n.name);
    if (n.dev || n.root.scope !== "test") continue;
    const via: string[] = [];
    for (let at = runtime.get(n.name); at; at = runtime.get(at)) via.unshift(at);
    const root = roots.find((r) => r.name === (via[0] ?? n.name));
    if (root) Object.assign(n, { via, root });
  }
  return { reached, requested };
}

const lineAt = (text: string, at: number | undefined) => (at === undefined ? undefined : text.slice(0, at).split("\n").length);

const toDependency = (n: Node): Dependency => ({
  name: n.name,
  range: n.version,
  locked: n.version,
  ecosystem: "maven",
  manifest: n.root.manifest,
  ...(n.root.line && { line: n.root.line }),
  via: n.via.length ? [...(n.root.via ?? []), ...n.via] : (n.root.via ?? []),
  ...(n.dev && { dev: true }),
});

/**
 * The packages each pom.xml, and each Gradle project without a gradle.lockfile, installs beyond what it declares
 * with a version: what its dependencies pull in, and dependencies whose version a parent POM or BOM sets (their
 * `via` names that parent or BOM).
 */
export async function mavenTransitive(root: string, manifests: string[], declared: Dependency[], options: MavenTreeOptions = {}): Promise<Dependency[]> {
  const concurrency = options.concurrency ?? 12;
  const pomFiles = manifests.filter((m) => posix.basename(m) === "pom.xml");
  const texts = new Map<string, string>();
  for (const file of pomFiles) {
    const text = await readFile(join(root, file), "utf8").catch(() => "");
    if (readPom(text)) texts.set(file, text);
  }
  const jdk = targetJdk([...texts.values()]);
  const own = new Map<string, RawPom>();
  const local = new Map<string, RawPom>();
  for (const [file, text] of texts) {
    const raw = withProfiles(readPom(text)!, { jdk, exists: (p) => existsSync(join(root, posix.dirname(file), p)) });
    own.set(file, raw);
    const group = raw.group ?? raw.parent?.group;
    if (group) local.set(`${group}:${raw.artifact}`, raw);
  }
  const poms = new Poms(local, options, { jdk });
  const out = new Map<string, Dependency>();
  const add = (d: Dependency) => {
    const key = `${d.name}@${d.range}`;
    const seen = out.get(key);
    if (!seen) out.set(key, d);
    else if (seen.dev && !d.dev) delete seen.dev;
  };

  // A parent POM the repository's other modules inherit from: its dependencies are read with each module.
  const parents = new Set([...local.values()].flatMap((r) => (r.parent ? [`${r.parent.group}:${r.parent.artifact}`] : [])));
  for (const [file, text] of texts) {
    const raw = own.get(file)!;
    const self = `${raw.group ?? raw.parent?.group}:${raw.artifact}`;
    if (raw.packaging === "pom" && parents.has(self)) continue;
    const model = await poms.effective(raw, 0);
    if (!model) continue;
    const named = new Set(declared.filter((d) => d.manifest === file).map((d) => d.name));
    const ownImports = new Set(raw.managed.filter((m) => m.scope === "import").map(ga));
    const parentLine = declared.find((d) => d.manifest === file && d.name === model.parent)?.line;
    const roots: Root[] = model.deps.flatMap((d) => {
      if (!d.version || d.scope === "system" || d.scope === "import" || local.has(ga(d))) return [];
      const name = ga(d);
      const owner = model.managed.get(name)?.owner;
      // Its version comes from a parent or a BOM when the POM doesn't write one out.
      const setBy = named.has(name) ? undefined : owner && ownImports.has(owner) ? owner : model.parent;
      return [{ name, version: d.version, scope: d.scope ?? "compile", manifest: file, line: lineAt(text, d.at) ?? parentLine, exclusions: d.exclusions, ...(setBy && { via: [setBy] }) }];
    });
    const { reached } = await walk((g, a, v) => poms.model(g, a, v), roots, (_, asked) => asked, model.managed, concurrency);
    for (const n of reached.values()) {
      if (n.via.length || !named.has(n.name)) add(toDependency(n));
    }
  }

  // Gradle: one tree per project, from the libraries its build files and version catalog declare.
  const gradle = new Map<string, Dependency[]>();
  for (const d of declared) {
    if (d.ecosystem !== "maven" || d.source || !(posix.basename(d.manifest).startsWith("build.gradle") || d.manifest.endsWith(".versions.toml"))) continue;
    const dir = posix.dirname(d.manifest);
    const project = d.manifest.endsWith(".versions.toml") && posix.basename(dir) === "gradle" ? posix.dirname(dir) : dir;
    gradle.set(project, [...(gradle.get(project) ?? []), d]);
  }
  // Gradle reads only some profiles, and the repository's POMs don't take part in its builds.
  const gradlePoms = new Poms(new Map(), options, { jdk, gradle: true });
  const load = (g: string, a: string, v: string, platform: boolean) => gradlePoms.gradle(g, a, v, platform);
  for (const [project, deps] of gradle) {
    if (await stat(join(root, project, "gradle.lockfile")).then(() => true, () => false)) continue;
    const roots: Root[] = deps.map((d) => ({ name: d.name, version: d.range, scope: d.dev ? "test" : "compile", manifest: d.manifest, ...(d.line && { line: d.line }) }));
    // Highest wins: walk again with the versions the last walk settled on, until they stop changing.
    let selected = new Map<string, string>();
    let result = await walk(load, roots, (_, asked) => asked, undefined, concurrency);
    for (let pass = 0; pass < 5; pass++) {
      const next = new Map<string, string>();
      for (const [name, asked] of result.requested) {
        const declaredHere = roots.filter((r) => r.name === name).map((r) => r.version);
        next.set(name, [...asked, ...declaredHere].sort(compareMavenVersions).at(-1)!);
      }
      if (next.size === selected.size && [...next].every(([k, v]) => selected.get(k) === v)) break;
      selected = next;
      result = await walk(load, roots, (name, asked) => selected.get(name) ?? asked, undefined, concurrency);
    }
    for (const n of result.reached.values()) if (n.via.length) add(toDependency(n));
  }
  return [...out.values()];
}
