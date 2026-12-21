import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/** Paths a repo asks Janusbot not to read, one gitignore-style pattern per line, at the repo's root. */
export const IGNORE_FILE = ".janusbotignore";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".vercel",
  ".turbo",
  "dist",
  "build",
  "out",
  "coverage",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  // Cargo's and Maven's build output, Gradle's cache, and .NET's intermediate files.
  "target",
  ".gradle",
  "obj",
  // Mix's fetched dependencies and build output, Dart's tool cache, and SwiftPM's build output.
  "deps",
  "_build",
  ".dart_tool",
  ".build",
  // Test fixtures: sample projects a test suite scans or builds, not code the repo runs. Go's tools skip testdata too.
  "fixtures",
  "__fixtures__",
  "testdata",
]);

export const JS_EXTENSIONS = [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"];
/** Read for string literals and imports, not parsed: Python, Go, Java, Kotlin, C#, Ruby and Rust. */
export const OTHER_EXTENSIONS = [".py", ".go", ".java", ".kt", ".cs", ".rb", ".rs"];
const MAX_FILE_BYTES = 1_000_000;

/**
 * Files that declare dependencies: npm, Python, Go, Cargo, Ruby, Maven, Gradle, .NET, Composer, pub, Mix and Swift
 * manifests, GitHub Actions workflows and actions (by `path`, the file's place in the repo), plus pages and
 * stylesheets that load from a CDN.
 */
export const isManifest = (name: string, path = name) =>
  name === "package.json" ||
  name === "pyproject.toml" ||
  /^requirements.*\.txt$/.test(name) ||
  name === "go.mod" ||
  name === "Cargo.toml" ||
  name === "Gemfile" ||
  name === "pom.xml" ||
  name === "build.gradle" ||
  name === "build.gradle.kts" ||
  /\.versions\.toml$/.test(name) ||
  /\.(cs|fs|vb)proj$/.test(name) ||
  name === "composer.json" ||
  name === "pubspec.yaml" ||
  name === "mix.exs" ||
  name === "Package.swift" ||
  isWorkflow(path) ||
  /\.(html?|css)$/.test(name);

/** A GitHub Actions workflow, or an action's own definition (a composite action's steps use others). */
export const isWorkflow = (path: string) => /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(path) || /(?:^|\/)action\.ya?ml$/.test(path);

/**
 * Source files and dependency manifests under `root`, as POSIX paths relative to it, plus every other file small
 * enough to read, for records that match config files and stylesheets by path.
 */
export async function listFiles(root: string): Promise<{ sources: string[]; manifests: string[]; others: string[] }> {
  const sources: string[] = [];
  const manifests: string[] = [];
  const others: string[] = [];
  const ignored = await readIgnoreFile(root);
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const rel = relative(root, path).split(sep).join("/");
    if (rel.split("/").some((part) => IGNORED_DIRS.has(part))) continue;
    if (ignored(rel)) continue;

    if (isManifest(entry.name, rel)) {
      if ((await stat(path)).size <= MAX_FILE_BYTES) manifests.push(rel);
    } else if (
      [...JS_EXTENSIONS, ...OTHER_EXTENSIONS].some((ext) => entry.name.endsWith(ext)) &&
      !entry.name.endsWith(".min.js") &&
      !entry.name.endsWith(".d.ts") &&
      (await stat(path)).size <= MAX_FILE_BYTES
    ) {
      sources.push(rel);
    } else {
      others.push(rel);
    }
  }
  return { sources: sources.sort(), manifests: manifests.sort(), others: others.sort() };
}

/**
 * The repo's `.janusbotignore`, as a test on POSIX paths relative to the root. Patterns follow .gitignore: `#`
 * comments, `*`, `?` and `**`, a leading `/` or a slash inside anchors to the root, a trailing `/` matches only
 * directories, and `!` brings back a path an earlier line left out. No file leaves nothing out.
 */
export async function readIgnoreFile(root: string): Promise<(path: string) => boolean> {
  const text = await readFile(join(root, IGNORE_FILE), "utf8").catch(() => "");
  return ignoreMatcher(text);
}

export function ignoreMatcher(text: string): (path: string) => boolean {
  const rules = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const negate = line.startsWith("!");
      let pattern = negate ? line.slice(1) : line;
      const dirOnly = pattern.endsWith("/");
      pattern = pattern.replace(/\/+$/, "");
      const anchored = pattern.includes("/");
      pattern = pattern.replace(/^\/+/, "");
      return { negate, dirOnly, regex: globToRegex(anchored ? pattern : `**/${pattern}`) };
    })
    .filter((rule) => rule.regex);
  if (rules.length === 0) return () => false;

  return (path) => {
    const parts = path.split("/");
    // The file itself, then each directory above it: a pattern for a directory leaves out everything under it.
    const candidates = parts.map((_, i) => ({ path: parts.slice(0, i + 1).join("/"), dir: i < parts.length - 1 }));
    let ignored = false;
    for (const rule of rules) {
      if (candidates.some((c) => (c.dir || !rule.dirOnly) && rule.regex!.test(c.path))) ignored = !rule.negate;
    }
    return ignored;
  };
}

function globToRegex(glob: string): RegExp | undefined {
  if (!glob) return undefined;
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      // `**/` matches no directories or any number of them; a trailing `**` matches everything below.
      if (glob[i + 2] === "/") {
        source += "(?:.*/)?";
        i += 2;
      } else {
        source += ".*";
        i += 1;
      }
    } else if (c === "*") source += "[^/]*";
    else if (c === "?") source += "[^/]";
    else source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}
