import { createHash } from "node:crypto";
import { HTTP_METHODS } from "./openapi-diff.ts";

/*
 * Getting a public spec into the one shape the differ reads: a single OpenAPI 3 document with local `$ref`s only.
 * Swagger 2.0 specs are converted (paths, parameters, request bodies, responses and definitions, which is all the
 * differ looks at), and specs split across files are bundled into one.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/* ---------------------------------------------------------------- Swagger 2 */

const REF_MOVES: [RegExp, string][] = [
  [/^#\/definitions\//, "#/components/schemas/"],
  [/^#\/parameters\//, "#/components/parameters/"],
  [/^#\/responses\//, "#/components/responses/"],
];

/** Every local `$ref` pointed at where OpenAPI 3 keeps the same thing. */
function moveRefs(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(moveRefs);
  if (!isObj(node)) return node;
  const out: Obj = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] = k === "$ref" && typeof v === "string" ? REF_MOVES.reduce((ref, [from, to]) => ref.replace(from, to), v) : moveRefs(v);
  }
  return out;
}

/** The schema a non-body Swagger 2 parameter describes inline. */
function paramSchema(p: Obj): Obj {
  const schema: Obj = {};
  for (const key of ["type", "format", "items", "enum", "default", "minimum", "maximum", "pattern"]) if (p[key] !== undefined) schema[key] = p[key];
  if (schema.type === "file") schema.type = "string";
  return schema;
}

/**
 * A Swagger 2.0 document as OpenAPI 3.0, as far as the differ reads one: servers from host and basePath, body and
 * form parameters as request bodies, response schemas under their media type, definitions as component schemas.
 */
export function swagger2ToOpenApi3(input: Obj): Obj {
  const doc = moveRefs(input) as Obj;
  const shared = isObj(doc.parameters) ? doc.parameters : {};
  const consumes = (o: Obj) => asArray(o.consumes ?? doc.consumes).find((m): m is string => typeof m === "string") ?? "application/json";
  const produces = (o: Obj) => asArray(o.produces ?? doc.produces).find((m): m is string => typeof m === "string") ?? "application/json";
  // Body and form parameters can't stay parameters in OpenAPI 3, so shared ones are looked up and inlined.
  const resolve = (p: unknown): unknown => {
    if (isObj(p) && typeof p.$ref === "string" && p.$ref.startsWith("#/components/parameters/")) {
      const target = shared[p.$ref.slice("#/components/parameters/".length)];
      if (isObj(target) && (target.in === "body" || target.in === "formData")) return target;
    }
    return p;
  };
  const param = (p: unknown): unknown => {
    if (!isObj(p) || typeof p.$ref === "string") return p;
    const { name, in: where, required } = p;
    return { name, in: where, ...(required === true && { required: true }), schema: p.schema ?? paramSchema(p) };
  };
  const response = (r: unknown, op: Obj): unknown => {
    if (!isObj(r) || typeof r.$ref === "string") return r;
    return { ...(r.schema !== undefined && { content: { [produces(op)]: { schema: r.schema } } }) };
  };

  const paths: Obj = {};
  for (const [path, rawItem] of Object.entries(isObj(doc.paths) ? doc.paths : {})) {
    if (!isObj(rawItem)) continue;
    const item: Obj = {};
    for (const method of HTTP_METHODS) {
      const op = rawItem[method];
      if (!isObj(op)) continue;
      const all = [...asArray(rawItem.parameters), ...asArray(op.parameters)].map(resolve);
      const body = all.find((p) => isObj(p) && p.in === "body") as Obj | undefined;
      const form = all.filter((p): p is Obj => isObj(p) && p.in === "formData");
      const out: Obj = { ...(op.operationId !== undefined && { operationId: op.operationId }) };
      const rest = all.filter((p) => !(isObj(p) && (p.in === "body" || p.in === "formData"))).map(param);
      if (rest.length) out.parameters = rest;
      if (body) {
        out.requestBody = { ...(body.required === true && { required: true }), content: { [consumes(op)]: { schema: body.schema ?? {} } } };
      } else if (form.length) {
        const media = form.some((f) => f.type === "file") ? "multipart/form-data" : "application/x-www-form-urlencoded";
        const required = form.filter((f) => f.required === true).map((f) => f.name);
        out.requestBody = {
          ...(required.length && { required: true }),
          content: {
            [media]: {
              schema: {
                type: "object",
                properties: Object.fromEntries(form.map((f) => [f.name, paramSchema(f)])),
                ...(required.length && { required }),
              },
            },
          },
        };
      }
      out.responses = Object.fromEntries(Object.entries(isObj(op.responses) ? op.responses : {}).map(([code, r]) => [code, response(r, op)]));
      item[method] = out;
    }
    paths[path] = item;
  }

  const schemes = asArray(doc.schemes).filter((s): s is string => typeof s === "string");
  const scheme = schemes.includes("https") ? "https" : (schemes[0] ?? "https");
  const host = typeof doc.host === "string" ? doc.host : undefined;
  const basePath = typeof doc.basePath === "string" && doc.basePath !== "/" ? doc.basePath : "";
  const parameters = Object.fromEntries(Object.entries(shared).filter(([, p]) => !(isObj(p) && (p.in === "body" || p.in === "formData"))).map(([k, p]) => [k, param(p)]));
  const responses = Object.fromEntries(Object.entries(isObj(doc.responses) ? doc.responses : {}).map(([k, r]) => [k, response(r, {})]));
  return {
    openapi: "3.0.0",
    info: doc.info,
    servers: host ? [{ url: `${scheme}://${host}${basePath}` }] : [],
    paths,
    components: { schemas: isObj(doc.definitions) ? doc.definitions : {}, parameters, responses },
  };
}

/* ------------------------------------------------------------- External refs */

/** Where bundled files live in the document. `#/__files/<key>/...` is an ordinary local ref to the differ. */
export const BUNDLED = "__files";

/** Most files one spec may be split across. */
export const MAX_SPEC_FILES = 2500;

const fileKey = (url: string) => `f${createHash("sha256").update(url).digest("hex").slice(0, 16)}`;

/** Whether a spec refers to anything outside itself. */
export function hasExternalRefs(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasExternalRefs);
  if (!isObj(node)) return false;
  if (typeof node.$ref === "string" && !node.$ref.startsWith("#")) return true;
  return Object.values(node).some(hasExternalRefs);
}

export interface BundleOptions {
  /** Applied to each file as it's loaded, e.g. normalizeNode. */
  transform?: (doc: unknown) => unknown;
  maxFiles?: number;
  concurrency?: number;
}

/**
 * One document from a spec split across files. Each file `doc` reaches through `$ref`s (relative to the file it's
 * written in) is loaded once, stored under `#/__files/<key>`, and every ref to it rewritten as a local one. Only
 * http(s) files are followed. Throws when a file can't be loaded or there are more than `maxFiles`: a spec with a
 * piece missing would read as a spec with operations removed.
 */
export async function bundleRefs(
  doc: unknown,
  baseUrl: string,
  load: (url: string) => Promise<unknown>,
  { transform = (d) => d, maxFiles = MAX_SPEC_FILES, concurrency = 8 }: BundleOptions = {},
): Promise<{ doc: unknown; files: number }> {
  const queued = new Set<string>();
  const queue: string[] = [];
  const rewrite = (node: unknown, fileUrl: string, root: boolean): unknown => {
    if (Array.isArray(node)) return node.map((n) => rewrite(n, fileUrl, root));
    if (!isObj(node)) return node;
    const out: Obj = {};
    for (const [k, v] of Object.entries(node)) out[k] = k === "$ref" ? v : rewrite(v, fileUrl, root);
    if (typeof node.$ref !== "string") return out;
    const ref = node.$ref;
    const hash = ref.indexOf("#");
    const file = hash < 0 ? ref : ref.slice(0, hash);
    const fragment = hash < 0 ? "" : ref.slice(hash + 1);
    if (!file) {
      if (!root) out.$ref = `#/${BUNDLED}/${fileKey(fileUrl)}${fragment}`;
      return out;
    }
    let target: URL;
    try {
      target = new URL(file, fileUrl);
    } catch {
      return out;
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") throw new Error(`The spec refers to ${target.href}, which isn't on the web.`);
    target.hash = "";
    const url = target.href;
    if (!queued.has(url)) {
      queued.add(url);
      queue.push(url);
    }
    out.$ref = `#/${BUNDLED}/${fileKey(url)}${fragment}`;
    return out;
  };

  const out = rewrite(doc, baseUrl, true) as Obj;
  const files = new Map<string, unknown>();
  while (queue.length) {
    if (queued.size > maxFiles) throw new Error(`The spec is split across more than ${maxFiles} files.`);
    const batch = queue.splice(0, concurrency);
    const loaded = await Promise.all(batch.map(async (url) => [url, transform(await load(url))] as const));
    for (const [url, file] of loaded) files.set(fileKey(url), rewrite(file, url, false));
  }
  if (files.size) out[BUNDLED] = Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)));
  return { doc: out, files: files.size };
}
