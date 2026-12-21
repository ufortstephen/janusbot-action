import semver from "semver";
import { cached, defaultCache, type LookupCache } from "./cache.ts";
import { ECOSYSTEM } from "./ecosystems.ts";
import { registryKey } from "./registry.ts";
import type { Advisory, AdvisorySeverity, ChangeRecord, Dependency, Ecosystem } from "./types.ts";

/*
 * Security advisories from OSV (https://osv.dev), which merges the GitHub Advisory Database, PyPA's advisories and
 * others. One querybatch call says which advisories affect each package version; each advisory's details (severity,
 * fixed versions) come from /v1/vulns/{id}. Both are cached like registry lookups.
 */

export const OSV_API = "https://api.osv.dev";
/** OSV takes at most 1000 queries per batch. */
const BATCH = 1000;
export const OSV_TTL_MS = 6 * 60 * 60 * 1000;

export interface AdvisoryOptions {
  /** Swappable for tests. */
  fetch?: typeof fetch;
  /** Where answers are kept between scans. Defaults to an in-memory cache unless `fetch` is swapped. */
  cache?: LookupCache;
  timeoutMs?: number;
  /** Parallel /v1/vulns lookups. */
  concurrency?: number;
  /** Most package versions to check in one scan. */
  limit?: number;
  api?: string;
}

/** A package at the exact version a repo installs. */
export interface AdvisoryQuery {
  name: string;
  ecosystem: Ecosystem;
  version: string;
}

const OSV_ECOSYSTEM = Object.fromEntries(Object.entries(ECOSYSTEM).map(([k, v]) => [k, v.osv])) as Record<Ecosystem, string>;

interface OsvBatchResponse {
  results?: { vulns?: { id: string }[]; next_page_token?: string }[];
}

interface OsvEvent {
  introduced?: string;
  fixed?: string;
  last_affected?: string;
  limit?: string;
}

export interface OsvVuln {
  id: string;
  summary?: string;
  details?: string;
  aliases?: string[];
  severity?: { type: string; score: string }[];
  database_specific?: { severity?: string };
  affected?: {
    package?: { name?: string; ecosystem?: string };
    ranges?: { type: string; events?: OsvEvent[] }[];
    versions?: string[];
    database_specific?: { severity?: string };
  }[];
}

/** A package version's key in `lookupAdvisories`' answer: one package can be installed at several versions. */
export const advisoryKey = (q: Pick<AdvisoryQuery, "ecosystem" | "name" | "version">) => `${registryKey(q.ecosystem, q.name)}@${q.version}`;

/**
 * The advisories affecting each package version, keyed by `advisoryKey`, most severe first.
 * Lookups that fail are skipped, so a scan never fails because OSV is slow; packages with no advisories are left
 * out of the map.
 */
export async function lookupAdvisories(queries: AdvisoryQuery[], options: AdvisoryOptions = {}): Promise<Map<string, Advisory[]>> {
  const get = options.fetch ?? fetch;
  const cache = options.cache ?? (options.fetch ? undefined : defaultCache);
  const api = options.api ?? OSV_API;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const unique = new Map<string, AdvisoryQuery>();
  for (const q of queries) unique.set(advisoryKey(q), q);
  // A lockfile's whole tree runs to a few thousand packages; the ones a repo declares come first.
  const todo = [...unique.values()].slice(0, options.limit ?? 5000);

  // 1. Which advisory ids affect each version, from the cache or one batch call.
  const ids = new Map<AdvisoryQuery, string[]>();
  const misses: AdvisoryQuery[] = [];
  for (const q of todo) {
    const hit = cache ? ((await cache.get(queryKey(q))) as string[] | undefined) : undefined;
    if (hit) ids.set(q, hit);
    else misses.push(q);
  }
  for (let i = 0; i < misses.length; i += BATCH) {
    const chunk = misses.slice(i, i + BATCH);
    let res: OsvBatchResponse | undefined;
    try {
      res = await post(get, `${api}/v1/querybatch`, { queries: chunk.map(osvQuery) }, timeoutMs);
    } catch {
      continue;
    }
    if (!res?.results) continue;
    for (const [j, q] of chunk.entries()) {
      const result = res.results[j];
      if (!result) continue;
      const found = (result.vulns ?? []).map((v) => v.id);
      // A package with more advisories than fit in one page: fetch the rest, a few pages at most.
      let token = result.next_page_token;
      for (let page = 0; token && page < 5; page++) {
        try {
          const more = await post(get, `${api}/v1/querybatch`, { queries: [{ ...osvQuery(q), page_token: token }] }, timeoutMs);
          found.push(...(more?.results?.[0]?.vulns ?? []).map((v) => v.id));
          token = more?.results?.[0]?.next_page_token;
        } catch {
          break;
        }
      }
      ids.set(q, found);
      if (cache) await cache.set(queryKey(q), found, OSV_TTL_MS);
    }
  }

  // 2. Each advisory's details, once per id.
  const allIds = [...new Set([...ids.values()].flat())];
  const vulns = new Map<string, OsvVuln>();
  const pending = [...allIds];
  const worker = async () => {
    for (let id = pending.shift(); id; id = pending.shift()) {
      try {
        const vuln = await cached(cache, `osv:vuln:${id}`, OSV_TTL_MS, () => getJson<OsvVuln>(get, `${api}/v1/vulns/${encodeURIComponent(id)}`, timeoutMs));
        if (vuln) vulns.set(id, vuln);
      } catch {
        // Leave it out; the others still count.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 8, pending.length) }, worker));

  // 3. One advisory per vulnerability, with the version that fixes it for this install.
  const out = new Map<string, Advisory[]>();
  for (const [q, list] of ids) {
    const details = list.map((id) => vulns.get(id)).filter((v): v is OsvVuln => Boolean(v));
    const advisories = toAdvisories(q, details);
    if (advisories.length) out.set(advisoryKey(q), advisories);
  }
  return out;
}

const queryKey = (q: AdvisoryQuery) => `osv:query:${q.ecosystem}:${q.name}:${q.version}`;
/**
 * OSV can't match a GitHub Actions version itself (its ranges are written without the tags' `v`), so an action's query
 * asks for every advisory on it, and `affects` keeps the ones that cover the version.
 */
const osvQuery = (q: AdvisoryQuery) => ({ package: { name: q.name, ecosystem: OSV_ECOSYSTEM[q.ecosystem] }, ...(q.ecosystem !== "actions" && { version: q.version }) });

async function post(get: typeof fetch, url: string, body: unknown, timeoutMs: number): Promise<OsvBatchResponse | undefined> {
  const res = await get(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res.ok ? ((await res.json()) as OsvBatchResponse) : undefined;
}

async function getJson<T>(get: typeof fetch, url: string, timeoutMs: number): Promise<T | undefined> {
  const res = await get(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  return res.ok ? ((await res.json()) as T) : undefined;
}

const SEVERITY_ORDER: AdvisorySeverity[] = ["critical", "high", "moderate", "low", "unknown"];

/** OSV's malicious-packages entries (`MAL-2024-1234`): the release is malware, not a vulnerable library. */
export const isMalicious = (id: string, aliases: string[] = []) => [id, ...aliases].some((x) => x.startsWith("MAL-"));

/** GitHub's rating where the advisory has one ("MODERATE" and "MEDIUM" both mean moderate). */
export function severityOf(v: OsvVuln): AdvisorySeverity {
  // Malware rates no lower than critical, whoever reported it.
  if (isMalicious(v.id, v.aliases)) return "critical";
  const raw = (v.database_specific?.severity ?? v.affected?.find((a) => a.database_specific?.severity)?.database_specific?.severity)?.toLowerCase();
  if (raw === "medium") return "moderate";
  return raw && (SEVERITY_ORDER as string[]).includes(raw) ? (raw as AdvisorySeverity) : "unknown";
}

/**
 * Turns OSV entries into advisories for one install. The same vulnerability often appears twice (a GHSA entry and
 * a PYSEC one that alias each other); the first one seen is kept, GitHub's first since it carries a severity.
 */
export function toAdvisories(q: AdvisoryQuery, vulns: OsvVuln[]): Advisory[] {
  const ordered = [...vulns].sort((a, b) => Number(!a.id.startsWith("GHSA-")) - Number(!b.id.startsWith("GHSA-")));
  const seen = new Set<string>();
  const out: Advisory[] = [];
  for (const v of ordered) {
    if (!affects(q, v)) continue;
    const names = [v.id, ...(v.aliases ?? [])];
    if (names.some((n) => seen.has(n))) continue;
    for (const n of names) seen.add(n);
    out.push({
      id: v.id,
      aliases: (v.aliases ?? []).filter((a) => a !== v.id),
      summary: (v.summary ?? v.details ?? "").split("\n")[0]!.trim(),
      severity: severityOf(v),
      fixed: fixedVersion(q, v),
      url: `https://osv.dev/vulnerability/${v.id}`,
    });
  }
  return out.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.id.localeCompare(b.id));
}

/** Names as each registry compares them: PyPI's ignore case and separators; NuGet, Packagist and GitHub ignore case. */
const normalize = (name: string, ecosystem: Ecosystem) =>
  ecosystem === "pypi" ? name.toLowerCase().replace(/[-_.]+/g, "-") : ["nuget", "packagist", "swift", "actions"].includes(ecosystem) ? name.toLowerCase() : name;

/**
 * Whether the installed version falls in one of `v`'s affected ranges, read as GitHub states them: an open-ended
 * range (introduced, never fixed) ends where the package's next range begins. OSV's copy of an advisory with one
 * range per major line drops that bound, so "3.x has no fix" reads as every version from 3.0.0 up, and nuxt 4.6.4
 * came back affected by advisories fixed in 4.6.4. With no range to read, OSV's answer stands.
 */
export function affects(q: AdvisoryQuery, v: OsvVuln): boolean {
  const spans: { from: string; to?: string; last?: boolean }[] = [];
  for (const a of v.affected ?? []) {
    if (a.package?.ecosystem !== OSV_ECOSYSTEM[q.ecosystem]) continue;
    if (normalize(a.package.name ?? "", q.ecosystem) !== normalize(q.name, q.ecosystem)) continue;
    // An explicit list of affected versions is exact.
    if (a.versions?.includes(q.version)) return true;
    for (const r of a.ranges ?? []) {
      if (r.type !== "SEMVER" && r.type !== "ECOSYSTEM") continue;
      let from: string | undefined;
      for (const e of r.events ?? []) {
        if (e.introduced !== undefined) {
          if (from !== undefined) spans.push({ from });
          from = e.introduced;
        } else if (from !== undefined && (e.fixed !== undefined || e.last_affected !== undefined)) {
          spans.push({ from, to: e.fixed ?? e.last_affected, last: e.fixed === undefined });
          from = undefined;
        }
      }
      if (from !== undefined) spans.push({ from });
    }
  }
  // An action's advisories come back whatever the version (`osvQuery`), so OSV's answer says nothing about it.
  if (spans.length === 0) return q.ecosystem !== "actions";
  const cmp = (a: string, b: string) => (a === "0" ? (b === "0" ? 0 : -1) : b === "0" ? 1 : compareVersions(a, b, q.ecosystem));
  return spans.some((s) => {
    // Capped only by a later line that has a fix: a newer line with none of its own says nothing about this one's end.
    const end = s.to ?? spans.filter((o) => o.to !== undefined && cmp(o.from, s.from) > 0).map((o) => o.from).sort(cmp)[0];
    const pastStart = cmp(q.version, s.from) >= 0;
    const beforeEnd = end === undefined || (s.to !== undefined && s.last ? cmp(q.version, end) <= 0 : cmp(q.version, end) < 0);
    return pastStart && beforeEnd;
  });
}

/**
 * The lowest release that fixes `v` for the installed version: the `fixed` event closing the affected range the
 * version falls in, else the lowest fixed version above it. Undefined when no fixed release exists.
 */
export function fixedVersion(q: AdvisoryQuery, v: OsvVuln): string | undefined {
  const candidates: string[] = [];
  for (const a of v.affected ?? []) {
    if (a.package?.ecosystem !== OSV_ECOSYSTEM[q.ecosystem]) continue;
    if (normalize(a.package.name ?? "", q.ecosystem) !== normalize(q.name, q.ecosystem)) continue;
    for (const r of a.ranges ?? []) {
      if (r.type !== "SEMVER" && r.type !== "ECOSYSTEM") continue;
      let introduced: string | undefined;
      for (const e of r.events ?? []) {
        if (e.introduced !== undefined) introduced = e.introduced;
        if (e.fixed === undefined) continue;
        const inside =
          (introduced === undefined || introduced === "0" || compareVersions(q.version, introduced, q.ecosystem) >= 0) &&
          compareVersions(q.version, e.fixed, q.ecosystem) < 0;
        if (inside) return e.fixed;
        if (compareVersions(e.fixed, q.version, q.ecosystem) > 0) candidates.push(e.fixed);
      }
    }
  }
  return candidates.sort((a, b) => compareVersions(a, b, q.ecosystem))[0];
}

/** PEP 440 releases compared by their numeric parts; a pre-release sorts before its release. */
function pypiCompare(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^(?:\d+!)?(\d+(?:\.\d+)*)(.*)$/.exec(v.trim()) ?? ["", "0", ""];
    return { nums: m[1]!.split(".").map(Number), pre: /^[-_.]?(a|b|rc|alpha|beta|c|pre|preview|dev)/i.test(m[2]!) };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  return Number(y.pre) - Number(x.pre);
}

/** Words Maven and NuGet put after a release that still mean the release itself. */
const RELEASE_QUALIFIER = /^[-_.]?(release|final|ga|jre|android)?$/i;

/**
 * Dotted releases compared by their numbers, for Go, Cargo, RubyGems, Maven and NuGet: `v` prefixes and `+build`
 * metadata ignored, and a qualifier (`-beta.2`, `.RC1`, `-SNAPSHOT`) sorting before its release unless it's one that
 * means the release (`.RELEASE`, `.Final`).
 */
function dottedCompare(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^v?(\d+(?:\.\d+)*)(.*)$/i.exec(v.trim().replace(/\+.*$/, "")) ?? ["", "0", ""];
    return { nums: m[1]!.split(".").map(Number), rest: RELEASE_QUALIFIER.test(m[2]!) ? "" : m[2]! };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d;
  }
  if (!x.rest || !y.rest) return Number(!x.rest) - Number(!y.rest);
  return x.rest.localeCompare(y.rest, "en", { numeric: true });
}

export function compareVersions(a: string, b: string, ecosystem: Ecosystem): number {
  if (ecosystem === "pypi") return pypiCompare(a, b);
  if (ecosystem !== "npm") return dottedCompare(a, b);
  const x = semver.valid(a) ?? semver.coerce(a)?.version;
  const y = semver.valid(b) ?? semver.coerce(b)?.version;
  if (!x || !y) return a.localeCompare(b);
  return semver.compare(x, y);
}

/** The version a dependency installs, when the scan knows it exactly: the lockfile's, or an exact pin. */
export function installedVersion(d: Dependency): string | undefined {
  if (d.locked) return d.locked;
  if (d.source === "engines") return undefined;
  if (d.ecosystem === "pypi") return /^===?([^,*;]+)$/.exec(d.range)?.[1];
  if (d.ecosystem === "npm") return semver.valid(d.range) ?? undefined;
  // go.mod, Maven and NuGet write one exact version; Cargo and RubyGems only when it's written `=x`.
  if (d.ecosystem === "cargo" || d.ecosystem === "rubygems") return /^=\s*([^,\s<>~^*]+)$/.exec(d.range.trim())?.[1];
  // An action's ref (`v4`, a commit) is a version only once the registry lookup resolves it, into `locked`.
  if (d.ecosystem === "actions") return undefined;
  // OSV's Go ranges are written without the `v`.
  return /^[\w.+-]+$/.test(d.range) ? (d.ecosystem === "go" ? d.range.replace(/^v/, "") : d.range) : undefined;
}

/** The lowest version that fixes every advisory, or undefined when one of them has no fix yet. */
export function minimumFixed(advisories: Advisory[], ecosystem: Ecosystem): string | undefined {
  if (advisories.some((a) => !a.fixed)) return undefined;
  return advisories.map((a) => a.fixed!).sort((a, b) => compareVersions(b, a, ecosystem))[0];
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const RATING: Record<AdvisorySeverity, string> = { critical: "critical", high: "high", moderate: "moderate", low: "low", unknown: "unrated" };

/**
 * A change record for a package version with advisories, so it's reported and fixed like a reviewed one: the fix
 * upgrades to the lowest version that clears every advisory. With no fixed release for one of them, it's an issue.
 * A package installed only for others (`via`) may be installed at several versions; one record covers them all.
 */
export function advisoryRecord(
  dep: Pick<Dependency, "name" | "ecosystem" | "via">,
  version: string | string[],
  advisories: Advisory[],
  { fixes, nested = false, allows }: { fixes?: { version: string; to?: string }[]; nested?: boolean; allows?: string } = {},
): ChangeRecord {
  const { name, ecosystem, via } = dep;
  const malicious = advisories.some((a) => isMalicious(a.id, a.aliases));
  if (malicious) return maliciousRecord(dep, [version].flat(), advisories);
  const versions = [version].flat();
  const range = versions.join(" || ");
  const installed = versions.length > 1 ? `${versions.slice(0, -1).join(", ")} and ${versions.at(-1)}` : versions[0]!;
  // "vite pulls in" or "vite pulls in, through chokidar,": how the repo comes to install it.
  // An empty chain: the lockfile installs it for something it doesn't name.
  const pulled = via?.length
    ? `, which ${via[0]} pulls in${via.length > 1 ? ` through ${via.slice(1).join(" and ")}` : ""},`
    : via
      ? ", which another dependency pulls in,"
      : "";
  // No lockfile pins it: the declared range (`allows`) lets a fresh install resolve to this version.
  const subject = allows ? `${name} ${allows}, which no lockfile pins, allows ${installed}, which` : `${name} ${installed}${pulled}`;
  // With a fix per copy: none when a copy has none; else the declared copy's, or the highest a pulled-in one needs.
  const perCopy = fixes && fixes.length > 1 ? fixes : undefined;
  const lowest = perCopy
    ? perCopy.some((f) => !f.to)
      ? undefined
      : via
        ? perCopy.map((f) => f.to!).sort((a, b) => compareVersions(b, a, ecosystem))[0]
        : perCopy[0]!.to
    : minimumFixed(advisories, ecosystem);
  // go.mod and workflows write versions with their `v`; OSV's Go and GitHub Actions ranges leave it off.
  const fixed = lowest && (ecosystem === "go" || ecosystem === "actions") && !lowest.startsWith("v") ? `v${lowest}` : lowest;
  const n = advisories.length;
  // The most severe few; the full list is in `advisories`, the PR body and the issue.
  const shown = advisories.slice(0, 5).map((a) => `${a.id} (${RATING[a.severity]})${a.summary ? `: ${a.summary}` : ""}`);
  const listed = `${shown.join("; ")}${n > shown.length ? `; and ${n - shown.length} more` : ""}`;
  return {
    id: `osv-${ecosystem}-${slug(name)}`,
    provider: ECOSYSTEM[ecosystem].label,
    target: `${name} ${installed}`,
    kind: "vulnerable",
    category: "security",
    origin: "osv",
    summary: `${subject} has ${n === 1 ? "a published security advisory" : `${n} published security advisories`}: ${listed}.`,
    migration: fixed
      ? allows
        ? `Raise the lower bound of ${name}'s range to ${fixed} or later, the lowest release that fixes ${n === 1 ? "it" : "all of them"}, so no install can resolve to an affected version.`
        : via
        ? `Get the lockfile to install ${name} ${fixed} or later, the lowest release that fixes ${n === 1 ? "it" : "all of them"}: refresh it within the ranges the packages that need it allow, else upgrade ${via[0] ?? "the dependency that needs it"} to a release that allows it, else override the version.`
        : `Upgrade ${name} to ${fixed} or later, the lowest release that fixes ${n === 1 ? "it" : "all of them"}, and fix anything the new version breaks.`
      : `No fixed release covers ${advisories.filter((a) => !a.fixed).map((a) => a.id).join(", ")} yet. Read the advisory for a workaround, or replace ${name}.`,
    sourceUrl: advisories[0]?.url ?? `https://osv.dev/list?q=${encodeURIComponent(name)}`,
    ecosystem,
    subject: name,
    appliesTo: { package: name, range },
    ...(via && { via }),
    ...(perCopy && { fixes: perCopy }),
    advisories,
    ...(fixed ? { upgrade: { package: name, to: fixed, ecosystem } } : { scope: "issue" as const, plan: [`Read ${advisories[0]?.url ?? "the advisory"} and decide on a workaround or a replacement package.`] }),
    matchers: [{ type: "dependency", package: name, range, ecosystem, ...((via || nested) && { transitive: true }) }],
    verified: true,
  };
}

/**
 * A record for a package version that is itself malware: it's removed, not upgraded, and the machines that installed
 * it are treated as compromised. One the dependencies pull in goes with the dependency that brings it.
 */
function maliciousRecord(dep: Pick<Dependency, "name" | "ecosystem" | "via">, versions: string[], advisories: Advisory[]): ChangeRecord {
  const { name, ecosystem, via } = dep;
  const installed = versions.join(", ");
  const ids = advisories.filter((a) => isMalicious(a.id, a.aliases)).map((a) => a.id);
  const through = via?.length ? `, which ${via[0]} pulls in,` : via ? ", which another dependency pulls in," : "";
  const range = versions.join(" || ");
  return {
    id: `osv-${ecosystem}-${slug(name)}`,
    provider: ECOSYSTEM[ecosystem].label,
    target: `${name} ${installed}`,
    kind: "vulnerable",
    category: "security",
    origin: "osv",
    malicious: true,
    summary: `${name} ${installed}${through} is a known malicious package (${ids.join(", ")}). Installing it may have run its code on every machine that did: developers' computers, CI and servers.`,
    migration: via?.length
      ? `Remove ${name}: upgrade or remove ${via[0]} so the lockfile no longer installs it, then rotate every secret those machines could read.`
      : `Remove ${name} from the dependencies and the lockfile, check that nothing still installs it, then rotate every secret the machines that installed it could read.`,
    sourceUrl: `https://osv.dev/vulnerability/${ids[0]}`,
    ecosystem,
    subject: name,
    appliesTo: { package: name, range },
    ...(via && { via }),
    advisories,
    scope: "issue",
    plan: [
      `Remove ${name}${via?.length ? `, and ${via[0]} if it can't be kept without it,` : ""} and reinstall from a clean lockfile.`,
      "Rotate every credential the machines that installed it could read: CI secrets, deploy keys, cloud and registry tokens.",
      `Read ${`https://osv.dev/vulnerability/${ids[0]}`} for what it does once installed.`,
    ],
    matchers: [{ type: "dependency", package: name, range, ecosystem, ...(via && { transitive: true }) }],
    verified: true,
  };
}
