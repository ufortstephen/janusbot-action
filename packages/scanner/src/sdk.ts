import semver from "semver";
import { ECOSYSTEM, majorOf, upgradeRange } from "./ecosystems.ts";
import type { ChangeRecord, Dependency, Ecosystem, RegistryInfo } from "./types.ts";

/**
 * Provider SDKs whose majors Janusbot follows, with the page that lists each major's breaking changes. When the
 * registry shows a newer major than the repo uses and no reviewed record covers the jump, the scan reports it from
 * this list, marked unverified until someone writes the record.
 */
export const TRACKED_SDKS: { name: string; ecosystem: Ecosystem; provider: string; changelog: string }[] = [
  { name: "openai", ecosystem: "npm", provider: "openai", changelog: "https://github.com/openai/openai-node/blob/master/CHANGELOG.md" },
  { name: "@anthropic-ai/sdk", ecosystem: "npm", provider: "anthropic", changelog: "https://github.com/anthropics/anthropic-sdk-typescript/blob/main/CHANGELOG.md" },
  { name: "stripe", ecosystem: "npm", provider: "stripe", changelog: "https://github.com/stripe/stripe-node/blob/master/CHANGELOG.md" },
  { name: "@google/genai", ecosystem: "npm", provider: "google", changelog: "https://github.com/googleapis/js-genai/blob/main/CHANGELOG.md" },
  { name: "ai", ecosystem: "npm", provider: "vercel-ai-sdk", changelog: "https://ai-sdk.dev/docs/migration-guides" },
  { name: "twilio", ecosystem: "npm", provider: "twilio", changelog: "https://github.com/twilio/twilio-node/blob/main/UPGRADE.md" },
  { name: "@sendgrid/mail", ecosystem: "npm", provider: "sendgrid", changelog: "https://github.com/sendgrid/sendgrid-nodejs/blob/main/UPGRADE.md" },
  { name: "@slack/web-api", ecosystem: "npm", provider: "slack", changelog: "https://github.com/slackapi/node-slack-sdk/blob/main/packages/web-api/CHANGELOG.md" },
  { name: "@octokit/rest", ecosystem: "npm", provider: "github", changelog: "https://github.com/octokit/rest.js/releases" },
  { name: "openai", ecosystem: "pypi", provider: "openai", changelog: "https://github.com/openai/openai-python/blob/main/CHANGELOG.md" },
  { name: "anthropic", ecosystem: "pypi", provider: "anthropic", changelog: "https://github.com/anthropics/anthropic-sdk-python/blob/main/CHANGELOG.md" },
  { name: "stripe", ecosystem: "pypi", provider: "stripe", changelog: "https://github.com/stripe/stripe-python/blob/master/CHANGELOG.md" },
];

export const trackedSdk = (name: string, ecosystem: Ecosystem) => TRACKED_SDKS.find((s) => s.name === name && s.ecosystem === ecosystem);

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * A record for a tracked SDK whose latest major is ahead of the one in use, made from the registry when no
 * reviewed record covers the jump. It points at the changelog and leaves the breaking changes to the agent.
 */
export function sdkMajorRecord(dep: Pick<Dependency, "name" | "ecosystem">, info: RegistryInfo): ChangeRecord | undefined {
  const sdk = trackedSdk(dep.name, dep.ecosystem);
  if (!sdk) return undefined;
  return majorUpgradeRecord(dep, info, { id: `sdk-major-${dep.ecosystem}-${slug(dep.name)}`, provider: sdk.provider, sourceUrl: sdk.changelog });
}

/** Where a package's releases are listed, for a requested upgrade of one Janusbot doesn't track. */
const releasesPage = (dep: Pick<Dependency, "name" | "ecosystem">) => ECOSYSTEM[dep.ecosystem].releases(dep.name);

/**
 * A record to bump any package to its latest major, for one someone asked to upgrade from the dashboard. Like an SDK
 * major made from the registry, it says only that a jump exists, and the agent reads the release notes for the rest.
 */
export function requestedUpgradeRecord(
  dep: Pick<Dependency, "name" | "ecosystem">,
  info: RegistryInfo,
  /** The version the request was made for. A newer major out since doesn't count: nobody asked for that one. */
  target?: string,
): ChangeRecord | undefined {
  let to = info;
  if (target && info.resolved) {
    const behind = majorOf(target) - majorOf(info.resolved);
    if (!(behind > 0)) return undefined;
    to = { ...info, latest: target, behind };
  }
  return majorUpgradeRecord(dep, to, { id: requestedUpgradeId(dep), provider: "packages", sourceUrl: releasesPage(dep) });
}

/** The id of the record an upgrade request makes, to tell its finding apart. */
export const requestedUpgradeId = (dep: Pick<Dependency, "name" | "ecosystem">) => `upgrade-${dep.ecosystem}-${slug(dep.name)}`;

function majorUpgradeRecord(
  dep: Pick<Dependency, "name" | "ecosystem">,
  info: RegistryInfo,
  { id, provider, sourceUrl }: { id: string; provider: string; sourceUrl: string },
): ChangeRecord | undefined {
  if (!info.behind || !info.latest || !info.resolved) return undefined;
  const latest = majorOf(info.latest);
  // 0.x releases break on minors; the registry's `behind` counts majors, so it only fires from 1.0 on.
  if (!Number.isFinite(latest)) return undefined;
  const to = upgradeRange(dep.ecosystem, info.latest, Boolean(semver.valid(info.latest)));
  return {
    id,
    provider,
    target: `${dep.name} ${majorOf(info.resolved)}.x (latest is ${info.latest})`,
    kind: "new_version",
    category: "sdk_major",
    origin: "registry",
    summary: `${dep.name} ${info.latest} is out, ${info.behind} major ${info.behind === 1 ? "version" : "versions"} ahead of the ${info.resolved} this repo uses. Major releases can remove or change APIs.`,
    migration: `Upgrade ${dep.name} to ${info.latest}. Read the changelog for each major between them and update the call sites it lists.`,
    sourceUrl,
    ecosystem: dep.ecosystem,
    subject: dep.name,
    appliesTo: { package: dep.name, range: `<${latest}.0.0` },
    upgrade: { package: dep.name, to, ecosystem: dep.ecosystem },
    matchers: [{ type: "dependency", package: dep.name, range: `<${latest}.0.0`, ecosystem: dep.ecosystem }],
    // Made from the registry's version list; nobody has checked the breaking changes yet.
    verified: false,
  };
}
