import { subjectOf } from "./subject.ts";
import { registryKey } from "./registry.ts";
import type { ChangeRecord, Dependency, Inventory, InventoryModel, InventoryPackage, RegistryInfo } from "./types.ts";

/**
 * Model IDs as they appear in code, optionally behind a gateway prefix (`anthropic/claude-…`). Prefixes are the
 * families providers name models with; anything else is ignored rather than guessed at.
 */
const MODEL_ID =
  /^(?:[a-z-]+\/)?((?:gpt-|chatgpt-|claude-|gemini-|gemma-|text-embedding-|dall-e-|whisper-|tts-|sora-|imagen-|veo-|omni-moderation|text-moderation|computer-use-|codex-)[\w.:-]*\w|o[1-9](?:-[\w.-]*\w)?)$/i;

const PROVIDER: [RegExp, string][] = [
  [/^claude-/, "anthropic"],
  [/^(gemini|gemma|imagen|veo)-|^text-embedding-00/, "google"],
];

const providerOf = (id: string) => PROVIDER.find(([re]) => re.test(id))?.[1] ?? "openai";

export function modelIdOf(value: string): string | undefined {
  if (value.length > 80 || /\s/.test(value)) return undefined;
  return MODEL_ID.exec(value)?.[1];
}

/** Lists the packages and models a repo uses, each tagged with the records whose findings touch it. */
export function buildInventory(
  dependencies: Dependency[],
  strings: { file: string; value: string; line: number }[],
  findings: { record: ChangeRecord }[],
  registry?: Map<string, RegistryInfo>,
): Inventory {
  const packages = new Map<string, InventoryPackage>();
  for (const d of dependencies) {
    const key = registryKey(d.ecosystem, d.name);
    let p = packages.get(key);
    if (!p) {
      p = { name: d.name, ecosystem: d.ecosystem, source: d.source, version: d.locked ?? d.range, manifests: [], recordIds: [] };
      const info = registry?.get(key);
      if (info) p.registry = info;
      packages.set(key, p);
    }
    if (!p.manifests.includes(d.manifest)) p.manifests.push(d.manifest);
    // Installed anywhere means it isn't only a CDN link.
    if (!d.source) delete p.source;
  }

  const models = new Map<string, InventoryModel>();
  for (const s of strings) {
    const id = modelIdOf(s.value);
    if (!id) continue;
    const m = models.get(id);
    if (m) m.places += 1;
    else models.set(id, { id, provider: providerOf(id), places: 1, first: { file: s.file, line: s.line }, recordIds: [] });
  }

  for (const { record } of findings) {
    const subject = subjectOf(record);
    const pkg = subject && packages.get(registryKey(record.ecosystem ?? "npm", subject));
    if (pkg && !pkg.recordIds.includes(record.id)) pkg.recordIds.push(record.id);
    // A model is affected when one of the record's string matchers matches it.
    for (const m of models.values()) {
      const hit = record.matchers.some((x) => x.type === "string" && x.regex.test(m.id));
      if (hit && !m.recordIds.includes(record.id)) m.recordIds.push(record.id);
    }
  }

  const byConcern = <T extends { recordIds: string[] }>(a: T, b: T) => b.recordIds.length - a.recordIds.length;
  return {
    packages: [...packages.values()].sort((a, b) => byConcern(a, b) || a.name.localeCompare(b.name)),
    models: [...models.values()].sort((a, b) => byConcern(a, b) || b.places - a.places || a.id.localeCompare(b.id)),
  };
}
