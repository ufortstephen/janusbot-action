import type { NapiConfig } from "@ast-grep/napi";

/** What kind of change a provider made. */
export type ChangeKind =
  | "removed" // calls stop working on the effective date
  | "renamed" // same behaviour under a new name
  | "signature_changed" // arguments or return shape changed
  | "deprecated" // still works, removal announced or expected
  | "new_version" // a newer version exists; upgrading is optional
  | "vulnerable"; // the version in use has a published security advisory

/**
 * What sort of maintenance a record asks for. Records without one are API changes. Each category has its own fix
 * path: an SDK major bumps the dependency and rewrites call sites, a security advisory bumps to the first fixed
 * version, and a framework migration may run the framework's official codemod first.
 */
export type ChangeCategory = "api" | "sdk_major" | "security" | "deprecation" | "framework";

/** Severity as the advisory database rates it (GitHub's scale). */
export type AdvisorySeverity = "critical" | "high" | "moderate" | "low" | "unknown";

/** One published security advisory affecting the version in use. */
export interface Advisory {
  /** OSV id, e.g. GHSA-35jh-r3h4-6jhm or PYSEC-2018-28. */
  id: string;
  /** Other ids for the same advisory, e.g. CVE-2021-23337. */
  aliases: string[];
  summary: string;
  severity: AdvisorySeverity;
  /** The lowest release that fixes it for the version in use. Missing when no fixed release exists yet. */
  fixed?: string;
  url: string;
}

/** An official codemod that does the mechanical part of a migration, run in the sandbox before the agent. */
export interface Codemod {
  /** Shell command run from the repo root, exactly as the framework documents it. */
  command: string;
  /** What it changes, for the agent and the PR. */
  description: string;
  /** Page that documents it. */
  sourceUrl: string;
}

/** Where in a repo a change can show up. A record matches if any of its matchers do. */
export type Matcher =
  /** ast-grep pattern run against JS/TS source, e.g. `$C.beta.assistants`. */
  | { type: "ast"; pattern: string; requires?: MatcherRequirement }
  /** Full ast-grep rule, for matches a pattern can't express (e.g. "key `x` inside a `tool()` call"). */
  | { type: "ast"; rule: NapiConfig["rule"]; requires?: MatcherRequirement }
  /**
   * Regex tested against the contents of string literals (model IDs, URLs, version pins). With `method` (uppercase,
   * e.g. `DELETE`), a literal sent with another HTTP method (HEAD counts as GET) or defining a server route doesn't
   * count; one whose method can't be told (returned from a function, say) still does.
   */
  /**
   * With `model`, the literal is a model ID: one used as data (a lookup table's key, `PRICES['gpt-4o']`) doesn't count,
   * and an ambiguous short one (`o1`, `o3-mini`) only counts where the code says it's a model (`model: 'o1'`).
   */
  | { type: "string"; regex: RegExp; method?: string; model?: boolean }
  /**
   * Lines in files whose repo-relative path matches `path` (config files, stylesheets, package.json scripts).
   * Without `regex`, the file existing is the match, pointing at its first line. With `classes`, `regex` only counts
   * where class names can be: inside quoted strings and template literals (class attributes, clsx or cva arguments)
   * and `@apply` rules, so comments and prose don't match.
   */
  | { type: "file"; path: RegExp; regex?: RegExp; requires?: MatcherRequirement; classes?: boolean }
  /**
   * A dependency whose declared version could fall in `range` (any version for `*`). Ecosystem defaults to npm.
   * `transitive` matches packages the lockfile installs only for other packages too.
   */
  | { type: "dependency"; package: string; range: string; ecosystem?: Ecosystem; transitive?: boolean };

/**
 * Only run a matcher in repos that declare this package, e.g. an internal SDK. Unlike a record's `appliesTo`, it
 * limits one matcher and leaves the record's other matchers (raw URLs, say) running everywhere.
 */
export interface MatcherRequirement {
  package: string;
  ecosystem?: Ecosystem;
}

/**
 * The registry a package comes from. CDN script tags count as npm, since that's what the CDNs serve. `go` is Go
 * modules, `cargo` crates.io, `maven` Maven Central (named `group:artifact`) and `nuget` NuGet.
 */
export type Ecosystem = "npm" | "pypi" | "go" | "cargo" | "rubygems" | "maven" | "nuget" | "packagist" | "pub" | "hex" | "swift" | "actions";

/** One reviewed change to a provider's API or SDK. */
export interface ChangeRecord {
  id: string;
  /** The provider's key, e.g. "stripe": the same for every record of one provider. */
  provider: string;
  /** How the provider is written, when the key alone doesn't say (auto-detected records), e.g. "Cisco Meraki". */
  providerName?: string;
  /** The thing that changed: an endpoint, parameter, model ID or SDK method. */
  target: string;
  kind: ChangeKind;
  /** ISO date the change takes effect (shutdown, retirement). Omit if none was announced. */
  effectiveDate?: string;
  summary: string;
  migration: string;
  sourceUrl: string;
  /** Only look for this change in repos that depend on this package version. */
  appliesTo?: { package: string; range: string };
  /** Registry `appliesTo` and `subject` live in. Defaults to npm. */
  ecosystem?: Ecosystem;
  /** Defaults to "api", or "deprecation" for records made from a registry notice. Read it with `categoryOf`. */
  category?: ChangeCategory;
  /**
   * Set when no person reviewed the record: "registry" from a publisher's deprecation notice or a newer SDK major,
   * "osv" from security advisories. "internal" for a breaking change between an organisation's own services, made
   * from its private specs; internal records belong to one organisation and never appear in the public list.
   * "auto" for a breaking change found by diffing a public provider's OpenAPI spec between two daily snapshots:
   * unverified until a person checks it, and only ever reported as an issue until then.
   */
  origin?: "registry" | "osv" | "internal" | "auto";
  /**
   * For an advisory on a package the repo only installs through others: the chain from the direct dependency that
   * pulls it in, e.g. `["vite", "chokidar"]`. The fix changes the lockfile, not a declared range.
   */
  via?: string[];
  /**
   * For an advisory on a package installed at several versions: each version's own lowest fix, so an old copy is
   * fixed on its own major rather than pushed to the newest copy's. The first is the declared copy, when there is one.
   */
  fixes?: { version: string; to?: string }[];
  /**
   * For several such advisories fixed together, in one lockfile change and one PR: the records it bundles. Each is
   * rescanned on its own, so the ones the fix cleared go in the PR and the rest in an issue.
   */
  bundle?: ChangeRecord[];
  /**
   * Set by the scan when every copy of the package the record is about is only for development and tests
   * (`Dependency.dev`): it never reaches production, so its finding ranks a step lower.
   */
  devOnly?: boolean;
  /**
   * For an advisory that the package version itself is malware (OSV's `MAL-` entries): no release fixes that. The
   * package comes out, and whatever the machines that installed it could reach is treated as exposed.
   */
  malicious?: boolean;
  /** The advisories a `vulnerable` record covers, most severe first. */
  advisories?: Advisory[];
  /** The dependency bump the fix makes, e.g. openai to ^7, or lodash to 4.17.21 for an advisory. */
  upgrade?: { package: string; to: string; ecosystem?: Ecosystem };
  /** Official codemods the fixer runs, in order, before the agent finishes the migration. */
  codemods?: Codemod[];
  /**
   * "issue" when the migration is too big for one safe PR: Janusbot opens an issue with `plan` instead of running
   * the agent. Defaults to "pr".
   */
  scope?: "pr" | "issue";
  /** The steps of the migration, for the issue a person works through. */
  plan?: string[];
  /** The package or runtime the change lives in, when it isn't `appliesTo.package` (e.g. `node`). */
  subject?: string;
  /** What to use instead when a whole package is deprecated, e.g. `sass` for node-sass. */
  replacement?: string;
  /** Other packages that also replace it, for when `replacement` doesn't fit the codebase. */
  alternatives?: { name: string; why: string }[];
  matchers: Matcher[];
  /** True once a person has checked the record against the source. */
  verified: boolean;
}

/** A dependency declared in a manifest (package.json, requirements.txt, go.mod, Cargo.toml, pom.xml…) or loaded from a CDN. */
export interface Dependency {
  name: string;
  range: string;
  ecosystem: Ecosystem;
  /** File the dependency was declared in, relative to the repo root. */
  manifest: string;
  /** Line it's declared on, when the reader knows it. */
  line?: number;
  /** The version the repo's lockfile installs, when one says. `range` is this when set. */
  locked?: string;
  /** The range as the manifest declares it, when a lockfile replaced it in `range`. */
  declared?: string;
  /** "cdn" for a `<script>` or stylesheet loaded from a CDN rather than installed; "engines" for package.json's `engines.node`. */
  source?: "cdn" | "engines";
  /**
   * For a package the lockfile installs only because other packages need it: the chain of packages from a direct
   * dependency down to it, e.g. `["vite", "chokidar"]` for braces. `manifest` and `line` are then its lockfile entry.
   */
  via?: string[];
  /**
   * Only for development and tests: declared as such (devDependencies, a test scope, a dev group), or installed only
   * because such dependencies need it. Never part of what the repo ships or runs in production.
   */
  dev?: boolean;
  /** For an action in a subdirectory of its repository (`github/codeql-action/init`): that subdirectory, `init`. */
  path?: string;
}

/** One place in the repo affected by a change. */
export interface Usage {
  file: string;
  line: number;
  column: number;
  snippet: string;
}

export type Severity = "broken" | "critical" | "high" | "medium" | "low";

export interface Finding {
  record: ChangeRecord;
  severity: Severity;
  /** Days until `effectiveDate`; negative once it has passed. */
  daysLeft?: number;
  usages: Usage[];
}

/** A dependency the repo declares, and the tracked changes that affect it. */
export interface InventoryPackage {
  name: string;
  /** Missing in inventories recorded before other ecosystems were read; treat those as npm. */
  ecosystem?: Ecosystem;
  /** Set when every use of it is a CDN link, or for the Node.js versions `engines` declares. */
  source?: "cdn" | "engines";
  /** The installed version when a lockfile says, otherwise the declared range. */
  version: string;
  /** Every file that declares it. */
  manifests: string[];
  /** Changes that affect it: reviewed records, plus `registry-…` ones made from a deprecation notice. */
  recordIds: string[];
  /** What its registry says, when the scan looked it up. */
  registry?: RegistryInfo;
}

/** A package as its registry describes it. */
export interface RegistryInfo {
  latest?: string;
  /** The version this repo gets: the pinned one, or the newest that satisfies its range. */
  resolved?: string;
  /** The publisher's deprecation notice (or, on PyPI, a yank reason or "inactive" status). */
  deprecated?: string;
  /** True when the whole package is deprecated, not only the version in use. */
  whole?: boolean;
  /** Major versions between `resolved` and `latest`. */
  behind?: number;
  /**
   * For a JavaScript action: the Node.js its `action.yml` runs on (`node20`) at the release in use, and when that one is
   * retired, the lowest later release that runs on a current one (none when no release does). For a repository whose
   * actions sit in subdirectories, `path` is the one in use on a retired Node.js, and the fix moves every one in use.
   */
  runtime?: { resolved: string; fix?: { tag: string; using: string }; path?: string };
}

/** A model ID found in the repo's code, and the tracked changes that affect it. */
export interface InventoryModel {
  id: string;
  provider: string;
  /** How many places use it, and the first of them. */
  places: number;
  first: { file: string; line: number };
  recordIds: string[];
}

/** What a repo uses: its packages and the models it calls. */
export interface Inventory {
  packages: InventoryPackage[];
  models: InventoryModel[];
}
