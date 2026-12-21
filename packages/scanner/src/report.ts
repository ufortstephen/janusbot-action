import type { ScanResult } from "./scan.ts";
import { CATEGORIES, CATEGORY_LABEL, categoryOf } from "./subject.ts";
import type { Finding, Inventory, InventoryPackage, Severity } from "./types.ts";

const COLORS: Record<Severity, string> = {
  broken: "\x1b[41;97m",
  critical: "\x1b[31m",
  high: "\x1b[33m",
  medium: "\x1b[36m",
  low: "\x1b[2m",
};
const RESET = "\x1b[0m";
const DIM = "\x1b[2m";

export function formatReport(result: ScanResult, { color = true } = {}): string {
  const c = (code: string, s: string) => (color ? `${code}${s}${RESET}` : s);
  const out: string[] = [];

  out.push(`Scanned ${result.filesScanned} files and ${result.dependencies.length} dependencies in ${result.root}`);
  if (result.findings.length === 0) {
    out.push("", "None of the changes Janusbot tracks affect this repo.");
    return out.join("\n");
  }

  const counts = result.findings.reduce<Partial<Record<Severity, number>>>((acc, f) => {
    acc[f.severity] = (acc[f.severity] ?? 0) + 1;
    return acc;
  }, {});
  out.push(
    `${result.findings.length} ${result.findings.length === 1 ? "change affects" : "changes affect"} this repo: ` +
      Object.entries(counts)
        .map(([s, n]) => c(COLORS[s as Severity], `${n} ${s}`))
        .join(", "),
  );

  const byCategory = CATEGORIES.map((k) => [k, result.findings.filter((f) => categoryOf(f.record) === k).length] as const).filter(([, n]) => n);
  if (byCategory.length > 1 || byCategory[0]?.[0] !== "api") {
    out.push(`By category: ${byCategory.map(([k, n]) => `${CATEGORY_LABEL[k]} ${n}`).join(", ")}`);
  }

  for (const f of result.findings) {
    out.push("");
    out.push(
      `${c(COLORS[f.severity], ` ${f.severity.toUpperCase()} `)} ${c(DIM, `[${CATEGORY_LABEL[categoryOf(f.record)]}]`)} ${f.record.providerName ?? f.record.provider}: ${f.record.target}`,
    );
    out.push(`  ${f.record.summary}${deadline(f)}`);
    for (const u of f.usages) out.push(`  ${c(DIM, `${u.file}:${u.line}`)}  ${truncate(u.snippet, 100)}`);
    out.push(`  Fix: ${f.record.migration}`);
    if (f.record.codemods?.length) out.push(`  Codemod: ${f.record.codemods.map((m) => m.command).join(" && ")}`);
    if (f.record.scope === "issue") out.push(`  ${c(DIM, "Too big for one PR: Janusbot opens an issue with a migration plan.")}`);
    out.push(`  ${c(DIM, `Source: ${f.record.sourceUrl}${f.record.verified ? "" : " (record not yet verified)"}`)}`);
  }
  return out.join("\n");
}

/** What the repo uses: flagged packages and models first, each with the changes that affect it. */
export function formatInventory(inventory: Inventory, { color = true } = {}): string {
  const c = (code: string, s: string) => (color ? `${code}${s}${RESET}` : s);
  const FLAG = "\x1b[33m";
  const OK = "\x1b[32m";
  const out: string[] = [];

  const flagged = inventory.packages.filter((p) => p.recordIds.length);
  const clear = inventory.packages.filter((p) => !p.recordIds.length);
  const label = (p: InventoryPackage) =>
    `${p.ecosystem && p.ecosystem !== "npm" ? `${p.ecosystem}:` : p.source === "cdn" ? "cdn:" : ""}${p.name}@${p.version}`;
  const latest = (p: InventoryPackage) => (p.registry?.behind ? c(DIM, ` → ${p.registry.latest}`) : "");
  out.push(`Packages: ${inventory.packages.length}, ${c(flagged.length ? FLAG : OK, `${flagged.length} flagged`)}`);
  const width = Math.max(0, ...flagged.map((p) => label(p).length));
  for (const p of flagged) out.push(`  ${c(FLAG, "!")} ${label(p).padEnd(width)}  ${c(DIM, p.recordIds.join(", "))}`);
  if (clear.length) out.push(`  ${c(OK, "✓")} ${clear.map((p) => `${c(DIM, label(p))}${latest(p)}`).join(c(DIM, ", "))}`);

  const models = inventory.models;
  const flaggedModels = models.filter((m) => m.recordIds.length).length;
  out.push("", `Models: ${models.length}, ${c(flaggedModels ? FLAG : OK, `${flaggedModels} flagged`)}`);
  if (!models.length) out.push(`  ${c(DIM, "No model IDs found in code.")}`);
  const idWidth = Math.max(0, ...models.map((m) => m.id.length));
  for (const m of models) {
    const mark = m.recordIds.length ? c(FLAG, "!") : c(OK, "✓");
    const where = `${m.places} ${m.places === 1 ? "place" : "places"}, ${m.first.file}:${m.first.line}`;
    const why = m.recordIds.length ? `  ${c(DIM, m.recordIds.join(", "))}` : "";
    out.push(`  ${mark} ${m.id.padEnd(idWidth)}  ${m.provider.padEnd(9)} ${c(DIM, where)}${why}`);
  }
  return out.join("\n");
}

function deadline(f: Finding): string {
  if (f.daysLeft === undefined || !f.record.effectiveDate) return "";
  if (f.daysLeft <= 0) return ` Stopped working ${f.record.effectiveDate} (${-f.daysLeft} days ago).`;
  return ` Deadline ${f.record.effectiveDate} (${f.daysLeft} days left).`;
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
