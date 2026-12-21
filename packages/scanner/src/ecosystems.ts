import type { Ecosystem } from "./types.ts";

/** Every registry Janusbot reads, in the order the dashboard lists them. */
export const ECOSYSTEMS: Ecosystem[] = ["npm", "pypi", "go", "cargo", "rubygems", "maven", "nuget", "packagist", "pub", "hex", "swift", "actions"];

export const isEcosystem = (s: string): s is Ecosystem => (ECOSYSTEMS as string[]).includes(s);

interface EcosystemInfo {
  /** How the registry is written: the provider of records made from it. */
  label: string;
  /** OSV's name for it (https://ossf.github.io/osv-schema/#affectedpackage-field). */
  osv: string;
  /** The package's page on the registry, or that of one version. */
  page: (name: string, version?: string) => string;
  /** Where its releases are listed. */
  releases: (name: string) => string;
}

const enc = encodeURIComponent;
/** `com.google.guava:guava` → its group and artifact. */
export const mavenParts = (name: string) => {
  const [group = "", artifact = ""] = name.split(":");
  return { group, artifact };
};

export const ECOSYSTEM: Record<Ecosystem, EcosystemInfo> = {
  npm: {
    label: "npm",
    osv: "npm",
    page: (n, v) => `https://www.npmjs.com/package/${n}${v ? `/v/${v}` : ""}`,
    releases: (n) => `https://www.npmjs.com/package/${n}?activeTab=versions`,
  },
  pypi: {
    label: "PyPI",
    osv: "PyPI",
    page: (n, v) => `https://pypi.org/project/${n}/${v ? `${v}/` : ""}`,
    releases: (n) => `https://pypi.org/project/${n}/#history`,
  },
  go: {
    label: "Go",
    osv: "Go",
    page: (n, v) => `https://pkg.go.dev/${n}${v ? `@${v}` : ""}`,
    releases: (n) => `https://pkg.go.dev/${n}?tab=versions`,
  },
  cargo: {
    label: "crates.io",
    osv: "crates.io",
    page: (n, v) => `https://crates.io/crates/${enc(n)}${v ? `/${enc(v)}` : ""}`,
    releases: (n) => `https://crates.io/crates/${enc(n)}/versions`,
  },
  rubygems: {
    label: "RubyGems",
    osv: "RubyGems",
    page: (n, v) => `https://rubygems.org/gems/${enc(n)}${v ? `/versions/${enc(v)}` : ""}`,
    releases: (n) => `https://rubygems.org/gems/${enc(n)}/versions`,
  },
  maven: {
    label: "Maven Central",
    osv: "Maven",
    page: (n, v) => {
      const { group, artifact } = mavenParts(n);
      return `https://central.sonatype.com/artifact/${enc(group)}/${enc(artifact)}${v ? `/${enc(v)}` : ""}`;
    },
    releases: (n) => {
      const { group, artifact } = mavenParts(n);
      return `https://central.sonatype.com/artifact/${enc(group)}/${enc(artifact)}/versions`;
    },
  },
  nuget: {
    label: "NuGet",
    osv: "NuGet",
    page: (n, v) => `https://www.nuget.org/packages/${enc(n)}${v ? `/${enc(v)}` : ""}`,
    releases: (n) => `https://www.nuget.org/packages/${enc(n)}#versions-body-tab`,
  },
  packagist: {
    label: "Packagist",
    osv: "Packagist",
    page: (n, v) => `https://packagist.org/packages/${n}${v ? `#${enc(v)}` : ""}`,
    releases: (n) => `https://packagist.org/packages/${n}`,
  },
  pub: {
    label: "pub.dev",
    osv: "Pub",
    page: (n, v) => `https://pub.dev/packages/${enc(n)}${v ? `/versions/${enc(v)}` : ""}`,
    releases: (n) => `https://pub.dev/packages/${enc(n)}/versions`,
  },
  hex: {
    label: "Hex",
    osv: "Hex",
    page: (n, v) => `https://hex.pm/packages/${enc(n)}${v ? `/${enc(v)}` : ""}`,
    releases: (n) => `https://hex.pm/packages/${enc(n)}/versions`,
  },
  // Swift packages are named by their repository, `github.com/vapor/vapor`, as OSV names them.
  swift: {
    label: "Swift Package Manager",
    osv: "SwiftURL",
    page: (n, v) => `https://${n}${v && n.startsWith("github.com/") ? `/releases/tag/${enc(v)}` : ""}`,
    releases: (n) => `https://${n}${n.startsWith("github.com/") ? "/tags" : ""}`,
  },
  // Actions are named by their repository, `actions/checkout`, without the path of one in a subdirectory.
  actions: {
    label: "GitHub Actions",
    osv: "GitHub Actions",
    page: (n, v) => `https://github.com/${n}${v ? `/tree/${enc(v)}` : ""}`,
    releases: (n) => `https://github.com/${n}/releases`,
  },
};

/** A release's leading number, `v` or not: `v2.3.1` → 2. NaN when it doesn't start with one. */
export const majorOf = (v: string) => Number.parseInt(v.replace(/^v/i, ""), 10);

/**
 * The manifest range an upgrade to `latest` writes: npm's, Composer's and pub's caret, a PEP 440 window, RubyGems' and
 * Mix's pessimistic `~>`, an action's major tag (`v4`), and the exact release everywhere else (go.mod, Maven, NuGet
 * and Cargo pin or read a bare version as a minimum, and Package.swift's `from:` is one).
 */
export function upgradeRange(ecosystem: Ecosystem, latest: string, valid: boolean): string {
  const major = majorOf(latest);
  switch (ecosystem) {
    case "npm":
    case "packagist":
    case "pub":
      return `^${valid ? latest : `${major}.0.0`}`;
    case "pypi":
      return `>=${latest},<${major + 1}`;
    case "rubygems":
    case "hex":
      return `~> ${latest}`;
    case "actions":
      return `v${major}`;
    default:
      return latest;
  }
}

/** Each registry's rules for package names. Anything else isn't looked up. */
export const PACKAGE_NAME: Record<Ecosystem, RegExp> = {
  npm: /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/,
  pypi: /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/,
  go: /^[a-z0-9.-]+\.[a-z]{2,}(?:\/[A-Za-z0-9._~-]+)+$/,
  cargo: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/,
  rubygems: /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
  maven: /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/,
  nuget: /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/,
  packagist: /^[a-z0-9](?:[_.-]?[a-z0-9]+)*\/[a-z0-9](?:(?:[_.]|-{1,2})?[a-z0-9]+)*$/,
  pub: /^[a-z_][a-z0-9_]*$/,
  hex: /^[a-z][a-z0-9_]*$/,
  swift: /^[a-z0-9.-]+\.[a-z]{2,}(?:\/[A-Za-z0-9._~-]+)+$/,
  actions: /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/,
};

export const validPackageName = (ecosystem: Ecosystem, name: string) => name.length <= 214 && PACKAGE_NAME[ecosystem].test(name);
