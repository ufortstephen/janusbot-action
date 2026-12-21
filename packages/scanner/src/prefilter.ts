import type { NapiConfig } from "@ast-grep/napi";
import type { Matcher } from "./types.ts";

/**
 * Text a file must contain for an AST matcher to have any chance of matching it, as groups: the file needs at
 * least one string from every group. Checking this with `includes` skips almost every file before parsing work,
 * which is most of a scan's time on big repos. When in doubt it requires nothing, so it never skips a real match.
 */
export type Requirement = string[][];

type Rule = NapiConfig["rule"];

/** ast-grep metavariables are `$` (or `$$$`) and capitals: `$A`, `$$$ARGS`. `$use` is an ordinary identifier. */
const META = /^\$+[A-Z_][A-Z0-9_]*$/;

/** Identifiers and keywords in an ast-grep pattern, minus metavariables: each must appear in the source verbatim. */
export function patternTokens(pattern: string): string[] {
  const words = pattern.match(/\$*[A-Za-z_][\w$]*/g) ?? [];
  return [...new Set(words.filter((w) => !META.test(w) && w.length >= 2))];
}

/**
 * The longest run of literal text a regex requires, e.g. `util.is` in `^util\.is(Array|Date)$`. Undefined when
 * the regex has a top-level alternation, or no run of three characters or more.
 */
export function longestLiteral(regex: string): string | undefined {
  let best = "";
  let run = "";
  const flush = () => {
    if (run.length > best.length) best = run;
    run = "";
  };
  for (let i = 0; i < regex.length; i++) {
    const c = regex[i]!;
    if (c === "\\") {
      const n = regex[++i] ?? "";
      if (/[A-Za-z0-9]/.test(n)) flush(); // \d, \w, \b and friends are classes, not text
      else run += n;
    } else if (c === "(" || c === "[") {
      flush();
      // Skip the group or class; what's inside is optional or alternative as far as we can tell.
      let depth = 0;
      for (; i < regex.length; i++) {
        const d = regex[i]!;
        if (d === "\\") i++;
        else if (d === "(" || d === "[") depth++;
        else if (d === ")" || d === "]") if (--depth === 0) break;
      }
    } else if (c === "?" || c === "*" || c === "{") {
      run = run.slice(0, -1); // the character before is optional
      flush();
      if (c === "{") while (i < regex.length && regex[i] !== "}") i++;
    } else if (c === "+") {
      flush();
    } else if (c === "|") {
      return undefined;
    } else if (c === "^" || c === "$" || c === ".") {
      flush();
    } else {
      run += c;
    }
  }
  flush();
  return best.length >= 3 ? best : undefined;
}

/** Literal text a regex can only match by containing, as alternatives; undefined when the regex isn't plain enough to tell. */
export function regexLiterals(regex: string): string[] | undefined {
  const body = regex.replace(/^\^/, "").replace(/(?<!\\)\$$/, "");
  const literal = String.raw`(?:[\w$ \-/:@]|\\[.\-/$()\[\]{}?*+|^])+`;
  const unescape = (s: string) => s.replace(/\\(.)/g, "$1");
  if (new RegExp(`^${literal}$`).test(body)) return [unescape(body)];
  const alt = body.match(new RegExp(`^\\((?:\\?:)?(${literal}(?:\\|${literal})*)\\)$`));
  if (alt) return alt[1]!.split(/(?<!\\)\|/).map(unescape);
  return undefined;
}

function ruleRequirement(rule: Rule | undefined): Requirement {
  if (!rule || typeof rule !== "object") return [];
  const r = rule as Record<string, unknown>;
  const groups: Requirement = [];
  if (typeof r.pattern === "string") groups.push(...patternTokens(r.pattern).map((t) => [t]));
  else if (r.pattern && typeof r.pattern === "object" && typeof (r.pattern as { context?: unknown }).context === "string") {
    groups.push(...patternTokens((r.pattern as { context: string }).context).map((t) => [t]));
  }
  if (typeof r.regex === "string") {
    const lits = regexLiterals(r.regex) ?? (longestLiteral(r.regex) && [longestLiteral(r.regex)!]);
    if (lits) groups.push(lits);
  }
  // The node a relational rule points at has to exist in the file too.
  for (const key of ["has", "inside", "follows", "precedes"]) groups.push(...ruleRequirement(r[key] as Rule));
  if (Array.isArray(r.all)) for (const child of r.all) groups.push(...ruleRequirement(child as Rule));
  if (Array.isArray(r.any)) {
    // Some branch matches, so the file holds at least one branch's text: one representative string per branch.
    const branches = (r.any as Rule[]).map(ruleRequirement);
    if (branches.length > 0 && branches.every((b) => b.length > 0)) groups.push([...new Set(branches.map((b) => b[0]!).flat())]);
  }
  // `not`, `kind` and `matches` say nothing about what text must be present.
  return groups;
}

export function requirementOf(matcher: Extract<Matcher, { type: "ast" }>): Requirement {
  return "pattern" in matcher ? patternTokens(matcher.pattern).map((t) => [t]) : ruleRequirement(matcher.rule);
}

export const satisfies = (text: string, req: Requirement) => req.every((group) => group.some((s) => text.includes(s)));
