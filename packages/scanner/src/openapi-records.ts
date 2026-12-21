import type { SpecChange } from "./openapi-diff.ts";
import type { ChangeKind, ChangeRecord, Matcher, MatcherRequirement } from "./types.ts";

/** An organisation's own service, as far as finding its callers goes. */
export interface InternalService {
  name: string;
  /** Base URLs clients call it at, e.g. `https://users.internal.example.com/v1`. Their hosts and paths sharpen the URL matcher. */
  baseUrls?: string[];
  /** The client SDK package, when there is one. Its method names are matched only in repos that depend on it. */
  sdkPackage?: string;
  ownerTeam?: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** One path segment's value in code: a literal id, or an interpolation such as `${user.id}`. */
const SEGMENT = "[^/?#\\s\"'`]+";
/** What a `*` in a base URL's host matches: part of a host name, or an interpolated one like `${region}`. */
const HOST_PART = "[^/\\s\"'`]+";

/**
 * A regex for string literals that call `path`, for example `/users/{id}/orders` matches `/users/42/orders`,
 * `${base}/users/${id}/orders` and `https://users.example.com/v1/users/${id}/orders`, and also `"/users/"` written before
 * a `+ id` concatenation. Undefined for `/`, which every URL contains. It only sees the path; the matcher's `method`
 * tells operations on the same path apart.
 *
 * A `*` in a base URL's host stands for any run of host characters, e.g. `https://*.atlassian.net`. With
 * `requireHost`, only full URLs on those hosts match, so a public API's `/users` doesn't flag every `/users` string in
 * a repo; it's undefined then when no base URL has a host.
 */
export function pathRegex(path: string, baseUrls: string[] = [], options: { requireHost?: boolean } = {}): RegExp | undefined {
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) return undefined;
  const isParam = (s: string) => /^\{[^}]*\}$/.test(s);
  const end = "/?(?:[?#].*)?$";
  const tail = (i: number): string => {
    if (i === segments.length) return end;
    const seg = segments[i]!;
    // The literal may stop right before a parameter, when the rest is added by concatenation.
    return isParam(seg) ? `/(?:$|${SEGMENT}${tail(i + 1)})` : `/${escape(seg)}${tail(i + 1)}`;
  };

  const hosts: string[] = [];
  const basePaths = new Set<string>();
  for (const raw of baseUrls) {
    try {
      const u = new URL(raw);
      hosts.push(escape(u.host).replace(/\\\*/g, HOST_PART));
      const p = u.pathname.replace(/\/+$/, "");
      if (p) basePaths.add(escape(p));
    } catch {
      // Not a URL; skip it.
    }
  }
  if (options.requireHost && hosts.length === 0) return undefined;
  const host = hosts.length ? `https?://(?:${hosts.join("|")})` : "https?://[^/\\s\"'`]+";
  // Start of the string, a full URL, or the end of an interpolated base like `${API_URL}`.
  const prefix = options.requireHost ? host : `(?:^|${host}|\\})`;
  const base = basePaths.size ? `(?:${[...basePaths].join("|")})?` : "";
  return new RegExp(`${prefix}${base}${tail(0)}`);
}

/** The method name a generated SDK most likely gives an operation: its operationId in camelCase. */
export function sdkMethodName(operationId: string): string | undefined {
  const words = operationId.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (words.length === 0) return undefined;
  const name = words
    .map((w, i) => (i === 0 ? w[0]!.toLowerCase() + w.slice(1) : w[0]!.toUpperCase() + w.slice(1)))
    .join("");
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : undefined;
}

/**
 * Where callers of a changed operation show up: the URL path in string literals passed to a call with the operation's
 * HTTP method (or one whose method can't be told), the SDK method (only in repos that depend on the SDK), and the
 * operationId itself as a string.
 */
export function internalMatchers(change: Pick<SpecChange, "path" | "operationId"> & { method?: string }, service: InternalService): Matcher[] {
  const matchers: Matcher[] = [];
  const url = pathRegex(change.path, service.baseUrls);
  if (url) matchers.push({ type: "string", regex: url, ...(change.method && { method: change.method.toUpperCase() }) });
  const method = change.operationId && service.sdkPackage ? sdkMethodName(change.operationId) : undefined;
  if (method && service.sdkPackage) {
    const requires = { package: service.sdkPackage };
    matchers.push({ type: "ast", pattern: `$C.${method}($$$ARGS)`, requires });
    matchers.push({ type: "ast", pattern: `${method}($$$ARGS)`, requires });
  }
  if (change.operationId && change.operationId.length >= 3) {
    matchers.push({ type: "string", regex: new RegExp(`^${escape(change.operationId)}$`) });
  }
  return matchers;
}

const KIND: Record<string, ChangeKind> = {
  "path-removed": "removed",
  "operation-removed": "removed",
  "parameter-renamed": "renamed",
};

/** The record kind a spec change becomes. */
export const specChangeKind = (change: Pick<SpecChange, "kind">): ChangeKind => KIND[change.kind] ?? "signature_changed";

/** The record's target for a spec change: the operation, and where in it. */
export const specChangeTarget = (change: Pick<SpecChange, "method" | "path" | "location">) =>
  change.location ? `${change.method} ${change.path} ${change.location}` : `${change.method} ${change.path}`;

/** What a caller does about `change`. `replacement` is the sentence that says where to find what replaces a removed operation. */
export function specMigration(change: SpecChange, replacement: string): string {
  const op = `${change.method} ${change.path}`;
  switch (change.kind) {
    case "path-removed":
    case "operation-removed":
      return `Stop calling ${op}. ${replacement}`;
    case "parameter-renamed":
      return `In calls to ${op}, send "${change.after}" instead of "${change.before}".`;
    case "parameter-removed":
      return `Stop sending ${change.location} to ${op}.`;
    case "parameter-required":
    case "request-field-required":
      return `Send ${change.location} on every call to ${op}.`;
    case "request-body-required":
      return `Send a request body on every call to ${op}.`;
    case "response-field-removed":
      return `Stop reading ${change.location} from ${op}.`;
    case "enum-value-removed":
      return `Stop sending ${change.before} as ${change.location} to ${op}.`;
    case "variant-removed":
      return `Stop sending the ${change.before} variant as ${change.location} to ${op}.`;
    case "type-changed":
      return `Send or read ${change.location} of ${op} as ${change.after} instead of ${change.before}.`;
    default:
      return `Update calls to ${op}.`;
  }
}

/** A breaking change as a change record the scanner and fixer understand, private to the organisation that owns it. */
export function internalRecord(
  change: SpecChange,
  service: InternalService,
  meta: { id: string; sourceUrl: string; effectiveDate?: string },
): ChangeRecord {
  const ask = service.ownerTeam ? `the ${service.ownerTeam} team` : `the owners of ${service.name}`;
  return {
    id: meta.id,
    provider: service.name,
    target: specChangeTarget(change),
    kind: specChangeKind(change),
    ...(meta.effectiveDate && { effectiveDate: meta.effectiveDate }),
    summary: change.message,
    migration: specMigration(change, `Ask ${ask} which operation replaces it.`),
    sourceUrl: meta.sourceUrl,
    origin: "internal",
    matchers: internalMatchers(change, service),
    // Read straight from the owner's own spec, so there's nothing for a person to check it against.
    verified: true,
  };
}

/* ---------------------------------------------------------- Stored records */

/** A matcher as JSON: regexes become their source and flags. */
export type StoredMatcher =
  | Exclude<Matcher, { type: "string" } | { type: "file" }>
  | { type: "string"; regex: string; flags?: string; method?: string; model?: boolean }
  | { type: "file"; path: string; regex?: string; requires?: MatcherRequirement };

export const storeMatchers = (matchers: Matcher[]): StoredMatcher[] =>
  matchers.map((m) =>
    m.type === "string"
      ? {
          type: "string",
          regex: m.regex.source,
          ...(m.regex.flags && { flags: m.regex.flags }),
          ...(m.method && { method: m.method }),
          ...(m.model && { model: true }),
        }
      : m.type === "file"
        ? { type: "file", path: m.path.source, ...(m.regex && { regex: m.regex.source }), ...(m.requires && { requires: m.requires }) }
        : m,
  );

export const loadMatchers = (stored: StoredMatcher[]): Matcher[] =>
  stored.map((m) =>
    m.type === "string"
      ? { type: "string", regex: new RegExp(m.regex, m.flags), ...(m.method && { method: m.method }), ...(m.model && { model: true }) }
      : m.type === "file"
        ? { type: "file", path: new RegExp(m.path), ...(m.regex && { regex: new RegExp(m.regex) }), ...(m.requires && { requires: m.requires }) }
        : m,
  );

/**
 * Matchers stored before URL matchers kept their method, given the method from the record's target (`DELETE /users/{id}`)
 * so they stop matching other methods without being rebuilt. Only URL regexes (the ones with a `/`) get it.
 */
export function withTargetMethod(matchers: Matcher[], target: string): Matcher[] {
  const method = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE) /.exec(target)?.[1];
  if (!method) return matchers;
  return matchers.map((m) => (m.type === "string" && !m.method && m.regex.source.includes("/") ? { ...m, method } : m));
}
