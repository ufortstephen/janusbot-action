import type { Finding } from "./types.ts";

/** An advisory someone ruled out for one package elsewhere, e.g. a dismissed Dependabot alert. */
export interface DismissedAdvisory {
  /** The advisory's ids: GHSA, CVE. */
  ids: string[];
  package: string;
}

/**
 * Findings without the advisories someone already dismissed for that package. A finding goes only when every one of
 * its advisories was dismissed; one with others left keeps them all, since its fix clears the dismissed ones anyway.
 * A malicious package stays whatever was dismissed: removing malware isn't a call to leave to an old alert.
 */
export function withoutDismissed(findings: Finding[], dismissed: DismissedAdvisory[]): Finding[] {
  if (!dismissed.length) return findings;
  const key = (pkg: string, id: string) => `${pkg.toLowerCase()} ${id.toUpperCase()}`;
  const ruledOut = new Set(dismissed.flatMap((d) => d.ids.map((id) => key(d.package, id))));
  return findings.filter((f) => {
    const { advisories, subject, malicious } = f.record;
    if (!advisories?.length || !subject || malicious) return true;
    return !advisories.every((a) => [a.id, ...a.aliases].some((id) => ruledOut.has(key(subject, id))));
  });
}
