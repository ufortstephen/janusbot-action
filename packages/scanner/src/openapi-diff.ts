/*
 * A focused breaking-change differ for OpenAPI 3.x specs, in plain TypeScript so it runs anywhere the scanner does
 * (oasdiff is a Go binary). It answers one question: which calls that worked against the old spec stop working
 * against the new one? It covers the changes that break callers most often:
 *
 * - removed paths and operations
 * - removed or renamed parameters
 * - parameters that became required, and new required parameters
 * - request bodies and request body fields that became required
 * - removed response fields
 * - enum values a request can no longer send
 * - type changes, judged by direction: a request type may widen, a response type may narrow
 *
 * It also lists the additions that break nothing (new operations, optional parameters and fields, new response
 * fields), so a diff can be shown in full. It follows local `$ref`s (`#/components/...`), merges `allOf` (so a field
 * removed from, or made required in, one member counts), and stops at cycles. Inside `oneOf`/`anyOf` it matches
 * variants by the strongest evidence both versions give (discriminator mapping, `$ref` name, a pinned constant, title,
 * then shape): a request variant that's gone is breaking, matched variants are compared like any schema, and changes
 * that rest on a shape match or a guessed rename carry `confidence: "low"`. It ignores status codes, security and
 * headers of responses.
 */

export const HTTP_METHODS = ["get", "put", "post", "delete", "patch", "options", "head", "trace"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export type BreakingKind =
  | "path-removed"
  | "operation-removed"
  | "parameter-removed"
  | "parameter-renamed"
  | "parameter-required"
  | "request-body-required"
  | "request-field-required"
  | "response-field-removed"
  | "enum-value-removed"
  | "variant-removed"
  | "type-changed";

export type AdditionKind =
  | "path-added"
  | "operation-added"
  | "parameter-added"
  | "parameter-optional"
  | "request-field-added"
  | "request-field-optional"
  | "response-field-added"
  | "enum-value-added"
  | "variant-added";

export interface SpecChange {
  kind: BreakingKind | AdditionKind;
  breaking: boolean;
  /** Upper case, e.g. `GET`. */
  method: string;
  /** As the new spec writes it, or the old one for something removed. */
  path: string;
  operationId?: string;
  /** Where in the operation, e.g. `query parameter "limit"` or `response 200 field "items[].id"`. Unset for a whole operation. */
  location?: string;
  /** The old name, type or enum value, for renames, type changes and enum removals. */
  before?: string;
  after?: string;
  /** One readable sentence. */
  message: string;
  /**
   * Set when the change rests on a guess about which `oneOf`/`anyOf` variant is which: "shape" when a variant could
   * only be told apart by its type and fields, "rename" when the one variant left on each side was taken for the same
   * one renamed. Such a change deserves a closer look before anyone acts on it.
   */
  matchedBy?: "shape" | "rename";
  confidence?: "low";
}

export interface SpecDiff {
  breaking: SpecChange[];
  /** Changes that keep every existing call working. */
  additions: SpecChange[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Why `doc` can't be diffed, or undefined when it's an OpenAPI 3.x document. */
export function specProblem(doc: unknown): string | undefined {
  if (!isObj(doc)) return "The spec isn't a JSON or YAML object.";
  if (typeof doc.swagger === "string") return "This is a Swagger 2.0 spec. Convert it to OpenAPI 3 first (for example with swagger2openapi).";
  if (typeof doc.openapi !== "string" || !/^3\.\d+/.test(doc.openapi)) return 'The spec needs an `openapi: "3.x"` field.';
  if (doc.paths !== undefined && !isObj(doc.paths)) return "`paths` must be an object.";
  return undefined;
}

/* ------------------------------------------------------------------- $refs */

const MAX_HOPS = 32;

/** Follows local `$ref`s to the object they point at. Remote refs resolve to nothing. */
function deref(doc: Obj, node: unknown): { node: unknown; refs: string[] } {
  const refs: string[] = [];
  let cur = node;
  for (let i = 0; i < MAX_HOPS && isObj(cur) && typeof cur.$ref === "string"; i++) {
    const ref = cur.$ref;
    if (refs.includes(ref) || !ref.startsWith("#/")) return { node: undefined, refs };
    refs.push(ref);
    cur = pointer(doc, ref.slice(2));
  }
  return { node: cur, refs };
}

function pointer(doc: Obj, path: string): unknown {
  let cur: unknown = doc;
  for (const raw of path.split("/")) {
    const key = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObj(cur) && !Array.isArray(cur)) return undefined;
    cur = (cur as Obj)[key];
  }
  return cur;
}

/* ----------------------------------------------------------------- Schemas */

interface Schema {
  /** JSON types it allows; undefined when the spec doesn't say. */
  types?: string[];
  enum?: unknown[];
  properties: Map<string, unknown>;
  required: Set<string>;
  items?: unknown;
  /** The variants of a `oneOf` or `anyOf`, as written. */
  variants?: unknown[];
  /** The `discriminator` beside them: the property naming each variant, and its mapping from names to `$ref`s. */
  discriminator?: { propertyName?: string; mapping: Map<string, string> };
}

/** How deep into nested fields a comparison goes. */
const MAX_DEPTH = 12;

/** A schema's type, enum, properties and items, with `allOf` merged. `seen` holds the refs above it, to stop at cycles. */
function normalize(doc: Obj, raw: unknown, seen: Set<string>): { schema: Schema; seen: Set<string> } | undefined {
  const { node, refs } = deref(doc, raw);
  if (refs.some((r) => seen.has(r)) || !isObj(node)) return undefined;
  const inner = new Set([...seen, ...refs]);
  const schema: Schema = { properties: new Map(), required: new Set() };
  const merge = (s: Obj, scope: Set<string>) => {
    const types = typeList(s);
    if (types) schema.types = schema.types ? schema.types.filter((t) => types.includes(t)) : types;
    if (Array.isArray(s.enum)) schema.enum = s.enum;
    if (isObj(s.properties)) for (const [k, v] of Object.entries(s.properties)) schema.properties.set(k, v);
    if (Array.isArray(s.required)) for (const r of s.required) if (typeof r === "string") schema.required.add(r);
    if (s.items !== undefined) schema.items = s.items;
    if (Array.isArray(s.oneOf)) schema.variants = s.oneOf;
    else if (Array.isArray(s.anyOf)) schema.variants = s.anyOf;
    if (isObj(s.discriminator)) {
      const d = s.discriminator;
      const mapping = new Map<string, string>();
      if (isObj(d.mapping)) for (const [name, ref] of Object.entries(d.mapping)) if (typeof ref === "string") mapping.set(ref, name);
      schema.discriminator = { ...(typeof d.propertyName === "string" && { propertyName: d.propertyName }), mapping };
    }
    if (Array.isArray(s.allOf)) {
      for (const part of s.allOf) {
        const { node: p, refs: r } = deref(doc, part);
        if (!isObj(p) || r.some((x) => scope.has(x))) continue;
        merge(p, new Set([...scope, ...r]));
      }
    }
  };
  merge(node, inner);
  if (!schema.types) {
    if (schema.properties.size) schema.types = ["object"];
    else if (schema.items !== undefined) schema.types = ["array"];
  }
  return { schema, seen: inner };
}

function typeList(s: Obj): string[] | undefined {
  const t = s.type;
  const list = typeof t === "string" ? [t] : Array.isArray(t) ? t.filter((x): x is string => typeof x === "string") : undefined;
  if (!list) return undefined;
  return s.nullable === true && !list.includes("null") ? [...list, "null"] : list;
}

const typeText = (types: string[]) => types.join(" or ");
/** Does a value of type `t` fit `types`? An integer is a number. */
const fits = (t: string, types: string[]) => types.includes(t) || (t === "integer" && types.includes("number"));
const show = (v: unknown) => (typeof v === "string" ? `"${v}"` : JSON.stringify(v));

interface Op {
  method: string;
  path: string;
  operationId?: string;
}

class Collector {
  readonly breaking: SpecChange[] = [];
  readonly additions: SpecChange[] = [];
  /** Set while comparing a variant pair that was guessed, so every change found inside says so. */
  guessed: SpecChange["matchedBy"];
  // Plain fields, not parameter properties: the Action and CLI run this file under Node's type stripping.
  readonly before: Obj;
  readonly after: Obj;
  constructor(before: Obj, after: Obj) {
    this.before = before;
    this.after = after;
  }

  add(op: Op, kind: SpecChange["kind"], breaking: boolean, message: string, extra: Partial<SpecChange> = {}) {
    const change: SpecChange = {
      kind,
      breaking,
      method: op.method,
      path: op.path,
      ...(op.operationId && { operationId: op.operationId }),
      ...extra,
      message: `${op.method} ${op.path}: ${message}`,
      ...(this.guessed && !extra.matchedBy && { matchedBy: this.guessed, confidence: "low" as const }),
    };
    (breaking ? this.breaking : this.additions).push(change);
  }
}

/** Where a field sits, e.g. `customer.email` or `items[].id`. */
const fieldPath = (parent: string, name: string) => (parent ? `${parent}.${name}` : name);

/** How a variant was told apart, strongest first. */
const EVIDENCE = ["discriminator", "ref", "const", "title", "shape"] as const;
type Evidence = (typeof EVIDENCE)[number];

/**
 * The names a `oneOf`/`anyOf` variant can be matched by across versions, by kind of evidence: its name in the
 * discriminator's mapping (or the value of the discriminating property), its `$ref` name, a property it pins to one
 * value, its title, and last its type and property names.
 */
function variantKeys(doc: Obj, raw: unknown, discriminator: Schema["discriminator"]): Map<Evidence, string> {
  const keys = new Map<Evidence, string>();
  const ref = isObj(raw) && typeof raw.$ref === "string" ? raw.$ref : undefined;
  if (ref && discriminator?.mapping.has(ref)) keys.set("discriminator", discriminator.mapping.get(ref)!);
  if (ref) keys.set("ref", ref.slice(ref.lastIndexOf("/") + 1));
  const { node } = deref(doc, raw);
  if (!isObj(node)) {
    keys.set("shape", "?");
    return keys;
  }
  const props = isObj(node.properties) ? node.properties : {};
  for (const [name, value] of Object.entries(props)) {
    const p = deref(doc, value).node;
    if (!isObj(p)) continue;
    const pinned = p.const !== undefined ? p.const : Array.isArray(p.enum) && p.enum.length === 1 ? p.enum[0] : undefined;
    if (pinned === undefined) continue;
    if (name === discriminator?.propertyName && !keys.has("discriminator")) keys.set("discriminator", `${name}=${show(pinned)}`);
    if (!keys.has("const")) keys.set("const", `${name}=${show(pinned)}`);
  }
  if (typeof node.title === "string" && node.title) keys.set("title", node.title);
  const types = typeList(node);
  keys.set("shape", `${types ? typeText(types) : "any"}${Object.keys(props).length ? ` {${Object.keys(props).sort().join(", ")}}` : ""}`);
  return keys;
}

interface Variant {
  raw: unknown;
  keys: Map<Evidence, string>;
}
/** The name a variant is shown by, and the evidence behind it. */
const best = (v: Variant): [Evidence, string] => {
  const kind = EVIDENCE.find((e) => v.keys.has(e))!;
  return [kind, v.keys.get(kind)!];
};

/**
 * Pairs the old and new variants, the strongest evidence first: one pass per kind, each pairing only variants both
 * sides name that way. When exactly one old and one new are left over, they're taken for the same variant changed
 * (a field added, say) and pair too, as a guess. Pairs matched by shape alone, and that guess, are marked so changes
 * found inside them say how sure the match is; so are removals and additions named only by shape.
 */
function pairVariants(c: Collector, before: unknown[], after: unknown[], discriminators: [Schema["discriminator"], Schema["discriminator"]]) {
  let a: Variant[] = before.map((raw) => ({ raw, keys: variantKeys(c.before, raw, discriminators[0]) }));
  const b: Variant[] = after.map((raw) => ({ raw, keys: variantKeys(c.after, raw, discriminators[1]) }));
  const pairs: { before: unknown; after: unknown; guessed?: SpecChange["matchedBy"] }[] = [];
  for (const kind of EVIDENCE) {
    a = a.filter((x) => {
      const key = x.keys.get(kind);
      const i = key === undefined ? -1 : b.findIndex((y) => y.keys.get(kind) === key);
      if (i < 0) return true;
      pairs.push({ before: x.raw, after: b[i]!.raw, ...(kind === "shape" && { guessed: "shape" as const }) });
      b.splice(i, 1);
      return false;
    });
  }
  if (a.length === 1 && b.length === 1) {
    pairs.push({ before: a[0]!.raw, after: b[0]!.raw, guessed: "rename" });
    return { pairs, removed: [], added: [] };
  }
  const named = (v: Variant) => {
    const [kind, key] = best(v);
    return { key, ...(kind === "shape" && { matchedBy: "shape" as const, confidence: "low" as const }) };
  };
  return { pairs, removed: a.map(named), added: b.map(named) };
}

/** Compares each pair of variants, marking what a guessed pair turns up. */
function comparePairs(c: Collector, pairs: ReturnType<typeof pairVariants>["pairs"], compare: (before: unknown, after: unknown) => void) {
  for (const pair of pairs) {
    const outer = c.guessed;
    c.guessed = outer ?? pair.guessed;
    try {
      compare(pair.before, pair.after);
    } finally {
      c.guessed = outer;
    }
  }
}

/** A request schema: what callers send must still be accepted. */
function compareRequest(c: Collector, op: Op, label: (field: string) => string, field: string, oldRaw: unknown, newRaw: unknown, seen: [Set<string>, Set<string>], depth: number) {
  if (depth > MAX_DEPTH) return;
  const o = normalize(c.before, oldRaw, seen[0]);
  const n = normalize(c.after, newRaw, seen[1]);
  if (!o || !n) return;
  const [a, b] = [o.schema, n.schema];
  const where = label(field);

  if (a.types && b.types) {
    const lost = a.types.filter((t) => !fits(t, b.types!));
    if (lost.length) {
      c.add(op, "type-changed", true, `${where} changed type from ${typeText(a.types)} to ${typeText(b.types)}.`, {
        location: where,
        before: typeText(a.types),
        after: typeText(b.types),
      });
      return; // what's inside a different type isn't comparable
    }
  }
  if (a.enum && b.enum) {
    const removed = a.enum.filter((v) => !b.enum!.some((w) => JSON.stringify(w) === JSON.stringify(v)));
    for (const v of removed) {
      c.add(op, "enum-value-removed", true, `${where} no longer accepts ${show(v)}.`, { location: where, before: show(v) });
    }
    const added = b.enum.filter((v) => !a.enum!.some((w) => JSON.stringify(w) === JSON.stringify(v)));
    for (const v of added) c.add(op, "enum-value-added", false, `${where} also accepts ${show(v)}.`, { location: where, after: show(v) });
  }

  for (const name of b.required) {
    if (a.required.has(name) || !b.properties.has(name)) continue;
    const at = label(fieldPath(field, name));
    const message = a.properties.has(name) ? `${at} is now required.` : `new required ${at}.`;
    c.add(op, "request-field-required", true, message, { location: at });
  }
  for (const name of a.required) {
    if (!b.required.has(name) && b.properties.has(name)) {
      const at = label(fieldPath(field, name));
      c.add(op, "request-field-optional", false, `${at} is now optional.`, { location: at });
    }
  }
  for (const [name, schema] of b.properties) {
    if (a.properties.has(name)) {
      compareRequest(c, op, label, fieldPath(field, name), a.properties.get(name), schema, [o.seen, n.seen], depth + 1);
    } else if (!b.required.has(name)) {
      const at = label(fieldPath(field, name));
      c.add(op, "request-field-added", false, `new optional ${at}.`, { location: at });
    }
  }
  if (a.items !== undefined && b.items !== undefined) {
    compareRequest(c, op, label, `${field}[]`, a.items, b.items, [o.seen, n.seen], depth + 1);
  }
  if (a.variants && b.variants) {
    const { pairs, removed, added } = pairVariants(c, a.variants, b.variants, [a.discriminator, b.discriminator]);
    for (const { key, ...how } of removed) c.add(op, "variant-removed", true, `${where} no longer accepts the ${key} variant.`, { location: where, before: key, ...how });
    for (const { key, ...how } of added) c.add(op, "variant-added", false, `${where} also accepts a ${key} variant.`, { location: where, after: key, ...how });
    comparePairs(c, pairs, (x, y) => compareRequest(c, op, label, field, x, y, [o.seen, n.seen], depth + 1));
  }
}

/** A response schema: what callers read must still be there, in a type they handle. */
function compareResponse(c: Collector, op: Op, label: (field: string) => string, field: string, oldRaw: unknown, newRaw: unknown, seen: [Set<string>, Set<string>], depth: number) {
  if (depth > MAX_DEPTH) return;
  const o = normalize(c.before, oldRaw, seen[0]);
  const n = normalize(c.after, newRaw, seen[1]);
  if (!o || !n) return;
  const [a, b] = [o.schema, n.schema];
  const where = label(field);

  if (a.types && b.types) {
    const surprise = b.types.filter((t) => !fits(t, a.types!));
    if (surprise.length) {
      c.add(op, "type-changed", true, `${where} changed type from ${typeText(a.types)} to ${typeText(b.types)}.`, {
        location: where,
        before: typeText(a.types),
        after: typeText(b.types),
      });
      return;
    }
  }
  if (a.enum && b.enum) {
    const added = b.enum.filter((v) => !a.enum!.some((w) => JSON.stringify(w) === JSON.stringify(v)));
    for (const v of added) c.add(op, "enum-value-added", false, `${where} can also be ${show(v)}.`, { location: where, after: show(v) });
  }
  for (const [name, schema] of a.properties) {
    const at = label(fieldPath(field, name));
    if (!b.properties.has(name)) {
      c.add(op, "response-field-removed", true, `${at} was removed.`, { location: at });
      continue;
    }
    compareResponse(c, op, label, fieldPath(field, name), schema, b.properties.get(name), [o.seen, n.seen], depth + 1);
  }
  for (const name of b.properties.keys()) {
    if (!a.properties.has(name)) {
      const at = label(fieldPath(field, name));
      c.add(op, "response-field-added", false, `new ${at}.`, { location: at });
    }
  }
  if (a.items !== undefined && b.items !== undefined) {
    compareResponse(c, op, label, `${field}[]`, a.items, b.items, [o.seen, n.seen], depth + 1);
  }
  // A variant a response stops sending is left out of both lists, on purpose. Code that handles each variant keeps
  // working when one never arrives, the same way a response enum may lose a value (a response may narrow). Code that
  // waits for that variant does break, but nothing in a spec says whether a caller relies on receiving it, and
  // flagging every narrowed response would bury the changes that do break calls. There is no list for notices, and
  // `additions` promises every call still works, which is true here but would read as something new. A new variant
  // is listed as an addition, since code may switch on each by name.
  if (a.variants && b.variants) {
    const { pairs, added } = pairVariants(c, a.variants, b.variants, [a.discriminator, b.discriminator]);
    for (const { key, ...how } of added) c.add(op, "variant-added", false, `${where} can also be a ${key} variant.`, { location: where, after: key, ...how });
    comparePairs(c, pairs, (x, y) => compareResponse(c, op, label, field, x, y, [o.seen, n.seen], depth + 1));
  }
}

/* -------------------------------------------------------------- Operations */

/** `/users/{id}` and `/users/{userId}` are the same endpoint to a caller. */
const normalizePath = (path: string) => path.replace(/\{[^}]*\}/g, "{}").replace(/\/+$/, "") || "/";

interface Param {
  name: string;
  in: string;
  required: boolean;
  schema: unknown;
  /** How it's matched across versions: path parameters by position, the rest by location and name. */
  key: string;
}

function operations(doc: Obj): Map<string, { op: Op; node: Obj; params: Param[] }> {
  const out = new Map<string, { op: Op; node: Obj; params: Param[] }>();
  const paths = isObj(doc.paths) ? doc.paths : {};
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = deref(doc, rawItem).node;
    if (!isObj(item)) continue;
    const order = [...path.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!);
    for (const method of HTTP_METHODS) {
      const node = deref(doc, item[method]).node;
      if (!isObj(node)) continue;
      const params = new Map<string, Param>();
      for (const raw of [...asArray(item.parameters), ...asArray(node.parameters)]) {
        const p = deref(doc, raw).node;
        if (!isObj(p) || typeof p.name !== "string" || typeof p.in !== "string") continue;
        const name = p.in === "header" ? p.name.toLowerCase() : p.name;
        const index = order.indexOf(p.name);
        const key = p.in === "path" && index >= 0 ? `path#${index}` : `${p.in}:${name}`;
        params.set(key, { name: p.name, in: p.in, required: p.in === "path" || p.required === true, schema: p.schema ?? contentSchema(doc, p.content), key });
      }
      const operationId = typeof node.operationId === "string" ? node.operationId : undefined;
      out.set(`${method.toUpperCase()} ${normalizePath(path)}`, {
        op: { method: method.toUpperCase(), path, ...(operationId && { operationId }) },
        node,
        params: [...params.values()],
      });
    }
  }
  return out;
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The JSON media type's schema, or the first media type's. */
function contentSchema(doc: Obj, content: unknown): unknown {
  const c = deref(doc, content).node;
  if (!isObj(c)) return undefined;
  const key = Object.keys(c).find((k) => /json/i.test(k)) ?? Object.keys(c)[0];
  const media = key ? deref(doc, c[key]).node : undefined;
  return isObj(media) ? media.schema : undefined;
}

const paramLabel = (p: Param) => `${p.in} parameter "${p.name}"`;
/** Same name, ignoring case, dashes and underscores: `page_size` and `pageSize`. */
const loose = (s: string) => s.toLowerCase().replace(/[-_]/g, "");

function compareParams(c: Collector, op: Op, before: Param[], after: Param[]) {
  const next = new Map(after.map((p) => [p.key, p]));
  const prev = new Map(before.map((p) => [p.key, p]));
  const removed = before.filter((p) => !next.has(p.key));
  const added = after.filter((p) => !prev.has(p.key));

  // A removed and an added parameter in the same place are a rename when their names match loosely, or when
  // they're the only change there.
  const renamed = new Map<Param, Param>();
  for (const r of removed) {
    const same = added.filter((a) => a.in === r.in && ![...renamed.values()].includes(a));
    const pick =
      same.find((a) => loose(a.name) === loose(r.name)) ??
      (same.length === 1 && removed.filter((x) => x.in === r.in).length === 1 ? same[0] : undefined);
    if (pick) renamed.set(r, pick);
  }
  for (const r of removed) {
    const to = renamed.get(r);
    if (to) {
      c.add(op, "parameter-renamed", true, `${paramLabel(r)} was renamed to "${to.name}".`, { location: paramLabel(r), before: r.name, after: to.name });
    } else {
      c.add(op, "parameter-removed", true, `${paramLabel(r)} was removed.`, { location: paramLabel(r), before: r.name });
    }
  }
  const renamedTo = new Set(renamed.values());
  for (const a of added) {
    if (renamedTo.has(a)) continue;
    if (a.required) c.add(op, "parameter-required", true, `new required ${paramLabel(a)}.`, { location: paramLabel(a) });
    else c.add(op, "parameter-added", false, `new optional ${paramLabel(a)}.`, { location: paramLabel(a) });
  }
  for (const b of after) {
    const a = prev.get(b.key);
    if (!a) continue;
    if (!a.required && b.required) c.add(op, "parameter-required", true, `${paramLabel(b)} is now required.`, { location: paramLabel(b) });
    if (a.required && !b.required) c.add(op, "parameter-optional", false, `${paramLabel(b)} is now optional.`, { location: paramLabel(b) });
    compareRequest(c, op, () => paramLabel(b), "", a.schema, b.schema, [new Set(), new Set()], 0);
  }
}

function compareRequestBody(c: Collector, op: Op, before: Obj, after: Obj) {
  const a = deref(c.before, before.requestBody).node;
  const b = deref(c.after, after.requestBody).node;
  if (!isObj(b)) return;
  if (b.required === true && (!isObj(a) || a.required !== true)) {
    c.add(op, "request-body-required", true, "the request body is now required.", { location: "request body" });
  }
  if (!isObj(a)) return;
  const label = (field: string) => (field ? `request body field "${field}"` : "the request body");
  compareRequest(c, op, label, "", contentSchema(c.before, a.content), contentSchema(c.after, b.content), [new Set(), new Set()], 0);
}

function compareResponses(c: Collector, op: Op, before: Obj, after: Obj) {
  const a = deref(c.before, before.responses).node;
  const b = deref(c.after, after.responses).node;
  if (!isObj(a) || !isObj(b)) return;
  const success = (r: Obj) => Object.keys(r).filter((k) => /^2(\d\d|XX)$/i.test(k));
  const newCodes = success(b);
  for (const code of success(a)) {
    const match = b[code] !== undefined ? code : newCodes[0];
    if (!match) continue;
    const oldRes = deref(c.before, a[code]).node;
    const newRes = deref(c.after, b[match]).node;
    if (!isObj(oldRes) || !isObj(newRes)) continue;
    const label = (field: string) => (field ? `response ${code} field "${field}"` : `the ${code} response`);
    compareResponse(c, op, label, "", contentSchema(c.before, oldRes.content), contentSchema(c.after, newRes.content), [new Set(), new Set()], 0);
  }
}

/** Every change from `before` to `after` that matters to a caller, split into breaking ones and harmless additions. */
export function diffSpecs(before: unknown, after: unknown): SpecDiff {
  for (const doc of [before, after]) {
    const problem = specProblem(doc);
    if (problem) throw new Error(problem);
  }
  const c = new Collector(before as Obj, after as Obj);
  const oldOps = operations(c.before);
  const newOps = operations(c.after);
  const newPaths = new Set([...newOps.keys()].map((k) => k.slice(k.indexOf(" ") + 1)));
  const oldPaths = new Set([...oldOps.keys()].map((k) => k.slice(k.indexOf(" ") + 1)));

  for (const [key, o] of oldOps) {
    const n = newOps.get(key);
    if (!n) {
      const whole = !newPaths.has(key.slice(key.indexOf(" ") + 1));
      c.add(o.op, whole ? "path-removed" : "operation-removed", true, whole ? "removed, along with the whole path." : "removed.");
      continue;
    }
    // Report under the new spec's names, so the dashboard and PRs point at what exists now.
    const op = { ...n.op, operationId: n.op.operationId ?? o.op.operationId };
    compareParams(c, op, o.params, n.params);
    compareRequestBody(c, op, o.node, n.node);
    compareResponses(c, op, o.node, n.node);
  }
  for (const [key, n] of newOps) {
    if (oldOps.has(key)) continue;
    const whole = !oldPaths.has(key.slice(key.indexOf(" ") + 1));
    c.add(n.op, whole ? "path-added" : "operation-added", false, "new operation.");
  }
  return { breaking: c.breaking, additions: c.additions };
}

/** Every operation in a spec, for listing a service's endpoints. */
export function specOperations(doc: unknown): Op[] {
  if (specProblem(doc)) return [];
  return [...operations(doc as Obj).values()].map((o) => o.op);
}
