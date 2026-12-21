import type { SgNode } from "@ast-grep/napi";

/**
 * What a URL literal is used for: sent with one of `methods`, defining a server route (`app.delete("/users/:id")`,
 * `@Get(...)`), which isn't a caller, or undefined when it can't be told.
 */
export type UrlUse = { methods: string[] } | "route" | undefined;

const VERBS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

/** A verb as a client spells it in a method name, e.g. `delete`, `DELETE`, or superagent's `del`. */
function verb(name: string): string | undefined {
  const upper = name.toUpperCase();
  if (upper === "DEL") return "DELETE";
  return VERBS.has(upper) ? upper : undefined;
}

/** Whether two methods reach the same operation. A HEAD is a GET without the body, so a removed GET breaks it too. */
export const sameMethod = (a: string, b: string) => (a === "HEAD" ? "GET" : a) === (b === "HEAD" ? "GET" : b);

/** Clients that send GET unless an options object says otherwise: `fetch(url)`, `axios({ url })`, `http.request(url)`. */
const FETCH_LIKE = new Set(["fetch", "$fetch", "ofetch", "ky", "got", "axios", "request", "Request", "useFetch", "superagent"]);

/** Calls that only build or encode a URL. The method is decided by whatever receives their result. */
const URL_BUILDERS = new Set(["URL", "encodeURI", "String"]);

/** Receivers whose verb methods send requests: `axios.get`, `this.http.delete`, `usersApi.post`, `apiClient.put`. */
const CLIENT_NAME = /^(axios|ky|got|superagent|request|needle|https?|\$http|\$fetch|ofetch|api|client|fetcher|agent)$|(Api|API|Client|Http|HTTP|Fetcher)$/;

/** Calls that make a client instance: `axios.create()`, `ky.extend()`, openapi-fetch's `createClient()`. */
const CLIENT_FACTORY = /^(axios|ky|got|ofetch|\$fetch)\.(create|extend)$|^createClient$/;

/** Receivers whose verb methods define routes: Express, Fastify, Hono, Koa routers. */
const ROUTER_NAME = /^(app|server|fastify|hono|express|routes?)$|(Router|router|Routes|App)$/;

/** Nodes a URL literal can sit in on its way to being an argument: concatenation, templates, casts, an options object. */
const PASS_THROUGH = new Set([
  "binary_expression",
  "parenthesized_expression",
  "template_substitution",
  "template_string",
  "as_expression",
  "satisfies_expression",
  "non_null_expression",
  "pair",
  "object",
]);

/** A literal's text, for strings and templates without substitutions. */
const unquote = (node: SgNode) =>
  node.is("string") || (node.is("template_string") && !node.has({ rule: { kind: "template_substitution" } }))
    ? node.text().slice(1, -1)
    : undefined;

/** The name a call is made by: `fetch` for `fetch(...)`, `delete` for `axios.delete(...)`, `URL` for `new URL(...)`. */
function calleeName(callee: SgNode): string | undefined {
  if (callee.is("identifier")) return callee.text();
  if (callee.is("member_expression")) return callee.field("property")?.text();
  return undefined;
}

/** The name a receiver goes by: `axios`, `http` for `this.http`, `users` for `users`. */
const receiverName = (node: SgNode) => (node.is("member_expression") ? node.field("property")?.text() : node.text());

/** Whether a receiver is an HTTP client: by its name, or because it's made by a client factory in the same file. */
function isClient(receiver: SgNode): boolean {
  if (receiver.is("call_expression")) return CLIENT_FACTORY.test(receiver.field("function")?.text() ?? "");
  const name = receiverName(receiver);
  if (!name) return false;
  if (CLIENT_NAME.test(name)) return true;
  return receiver
    .getRoot()
    .root()
    .findAll({ rule: { kind: "variable_declarator" } })
    .some((d) => d.field("name")?.text() === name && CLIENT_FACTORY.test(d.field("value")?.field("function")?.text() ?? ""));
}

/** The method an options object sets: a literal `method`, null when it has none, undefined when it's computed or spread. */
function optionsMethod(options: SgNode): string | null | undefined {
  for (const child of options.namedChildren()) {
    if (child.is("spread_element")) return undefined;
    if (child.is("shorthand_property_identifier") && child.text() === "method") return undefined;
    if (!child.is("pair") || child.field("key")?.text().replace(/^["']|["']$/g, "") !== "method") continue;
    const value = child.field("value");
    const literal = value ? unquote(value) : undefined;
    return literal !== undefined ? verb(literal) : undefined;
  }
  return null;
}

/**
 * Where a value ends up: the methods of the request it's sent in, a route, "unknown" for a request whose method can't
 * be told, or undefined when it isn't passed to anything known. `trace` follows a `const`/`let` it initialises.
 */
function sink(start: SgNode, trace: boolean): string[] | "route" | "unknown" | undefined {
  let node = start;
  for (;;) {
    let parent = node.parent();
    while (parent && PASS_THROUGH.has(String(parent.kind()))) {
      node = parent;
      parent = node.parent();
    }
    if (trace && parent?.is("variable_declarator") && parent.field("value")?.id() === node.id()) return traced(parent);
    if (!parent?.is("arguments")) return undefined;
    const call = parent.parent();
    if (!call || !(call.is("call_expression") || call.is("new_expression"))) return undefined;
    if (call.parent()?.is("decorator")) return "route";
    const callee = call.field("function") ?? call.field("constructor");
    const name = callee && calleeName(callee);
    if (!callee || !name) return undefined;
    // `new URL("/users/1", base)` is still the URL; keep looking for the call it's passed to.
    if (URL_BUILDERS.has(name)) {
      node = call;
      continue;
    }
    const named = verb(name);
    const receiver = callee.is("member_expression") ? callee.field("object") : null;
    if (receiver && (named || name === "route" || name === "all")) {
      if (ROUTER_NAME.test(receiverName(receiver) ?? "")) return "route";
      // `client.DELETE` (openapi-fetch) is never a Map; `map.get(key)` often is.
      if (named && (name === name.toUpperCase() || isClient(receiver))) return [named];
      if (named) return undefined;
    }
    const args = parent.namedChildren();
    for (const arg of args) {
      const v = unquote(arg);
      const m = v && v === v.toUpperCase() ? verb(v) : undefined;
      if (m) return [m];
    }
    if (!FETCH_LIKE.has(name)) return undefined;
    let method: string | undefined = "GET";
    for (const arg of args) {
      if (arg.is("object")) {
        const m = optionsMethod(arg);
        if (m !== null) return m ? [m] : "unknown";
      } else if (arg.id() !== node.id() && (arg.is("identifier") || arg.is("member_expression") || arg.is("call_expression"))) {
        // Options passed in a variable could set any method.
        method = undefined;
      }
    }
    return method ? [method] : "unknown";
  }
}

/**
 * Where a `const`/`let` initialised with a URL is sent, from its uses in the same scope: every method it's sent with,
 * unknown if any request it's sent in has a method that can't be told.
 */
function traced(declarator: SgNode): ReturnType<typeof sink> {
  const id = declarator.field("name");
  if (!id?.is("identifier")) return undefined;
  const scope = declarator.ancestors().find((a) => a.is("statement_block") || a.is("program"));
  if (!scope) return undefined;
  const methods = new Set<string>();
  let route = false;
  for (const ref of scope.findAll({ rule: { any: [{ kind: "identifier" }, { kind: "shorthand_property_identifier" }] } })) {
    if (ref.id() === id.id() || ref.text() !== id.text()) continue;
    const use = sink(ref, false);
    if (use === "unknown") return "unknown";
    if (use === "route") route = true;
    else if (use) for (const m of use) methods.add(m);
  }
  return methods.size ? [...methods] : route ? "route" : undefined;
}

/**
 * What a URL literal is used for, in JS/TS. Recognises verb methods on HTTP clients (`axios.delete`, `ky.get`,
 * `superagent.del`, `this.http.put`, an `axios.create()` instance, openapi-fetch's `client.DELETE`), a `method` in an
 * options object (`fetch(url, { method })`, `axios({ method, url })`, `http.request(url, { method })`), a verb literal
 * argument (`request("DELETE", url)`), and fetch-style calls without one, which send GET. Follows a `const`/`let` the
 * literal initialises to the calls it's passed to. Route definitions (`app.delete(...)`, `router.get(...)`, Nest's
 * `@Delete(...)`) come back as "route". Undefined when it can't be told: `map.get(url)`, a function's return value, an
 * unknown call.
 */
export function urlUse(literal: SgNode): UrlUse {
  const use = sink(literal, true);
  return use === "route" ? "route" : Array.isArray(use) ? { methods: use } : undefined;
}

/** Python receivers whose verb methods send requests: `requests.get`, `httpx.delete`, `self.session.post`. */
const PY_CLIENT = /^(requests|httpx|aiohttp|session|client|http|api)$|(_session|_client|_api)$/;

/**
 * What a URL literal is used for, judged from the text before it on its line, for languages that aren't parsed
 * (Python): a decorator (`@app.get(`, `@router.delete(`) defines a route; `requests.delete(`, `httpx.get(`,
 * `session.post(` or `requests.request("DELETE", ` send one. Undefined otherwise.
 */
export function lineUse(before: string): UrlUse {
  if (/^\s*@/.test(before)) return "route";
  const call = /(\w+)\.(\w+)\(\s*(?:[rRbBfFuU]{1,2})?$/.exec(before);
  if (call) {
    const m = verb(call[2]!);
    return m && PY_CLIENT.test(call[1]!) ? { methods: [m] } : undefined;
  }
  const request = /\brequest\(\s*["']([A-Za-z]+)["']\s*,\s*(?:[rRbBfFuU]{1,2})?$/.exec(before);
  const m = request && verb(request[1]!);
  return m ? { methods: [m] } : undefined;
}
