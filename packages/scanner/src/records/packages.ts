import type { ChangeRecord, Matcher } from "../types.ts";
import { CODEMODS } from "./frameworks.ts";
import { callKey } from "./rules.ts";

const NEXT_16 = "https://nextjs.org/docs/app/guides/upgrading/version-16";
const REACT_19 = "https://react.dev/blog/2024/04/25/react-19-upgrade-guide";
const NODE_DEPRECATIONS = "https://nodejs.org/api/deprecations.html";
const npmPage = (name: string) => `https://www.npmjs.com/package/${name}`;

const dep = (name: string, range = "*"): Matcher => ({ type: "dependency", package: name, range });
/** An import or require of `name` or one of its subpaths. */
const importOf = (name: string): Matcher => ({
  type: "string",
  regex: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(\\/.*)?$`),
});

/** A whole npm package its maintainers have deprecated, with the notice's replacement. */
function deprecatedPackage(
  id: string,
  provider: string,
  name: string,
  replacement: string,
  summary: string,
  migration: string,
  extra: Partial<ChangeRecord> = {},
): ChangeRecord {
  return {
    id,
    provider,
    target: `${name} package`,
    kind: "deprecated",
    summary,
    migration,
    sourceUrl: npmPage(name),
    replacement,
    category: "deprecation",
    // Scoped to repos that declare it, so a string that happens to equal the name (`"request"`) isn't flagged elsewhere.
    appliesTo: { package: name, range: "*" },
    matchers: [dep(name), importOf(name)],
    verified: false,
    ...extra,
  };
}

export const nextjs: ChangeRecord[] = [
  {
    id: "next-16-sync-request-apis",
    provider: "nextjs",
    target: "synchronous cookies(), headers() and draftMode()",
    kind: "removed",
    summary:
      "Next.js 16 removed synchronous access to the request APIs. cookies(), headers(), draftMode(), params and " +
      "searchParams can only be awaited.",
    migration: "Await them: `(await cookies()).get(...)`. The `next-async-request-api` codemod handles most call sites.",
    sourceUrl: NEXT_16,
    appliesTo: { package: "next", range: "*" },
    matchers: [
      { type: "ast", pattern: "cookies().$M($$$)" },
      { type: "ast", pattern: "headers().$M($$$)" },
      { type: "ast", pattern: "draftMode().$M" },
    ],
    codemods: [CODEMODS.nextAsyncRequestApi],
    verified: true,
  },
  {
    id: "next-16-middleware-to-proxy",
    provider: "nextjs",
    target: "middleware file and export",
    kind: "deprecated",
    summary: "Next.js 16 renamed middleware to proxy. The middleware filename and named export are deprecated.",
    migration:
      "Rename middleware.ts to proxy.ts and the exported function to `proxy`. Proxy always runs on Node.js; " +
      "keep middleware only if you need the edge runtime.",
    sourceUrl: NEXT_16,
    appliesTo: { package: "next", range: ">=16" },
    matchers: [
      { type: "ast", pattern: "export function middleware($$$) { $$$ }" },
      { type: "ast", pattern: "export async function middleware($$$) { $$$ }" },
    ],
    codemods: [CODEMODS.nextMiddlewareToProxy],
    verified: true,
  },
  {
    id: "next-16-revalidate-tag-profile",
    provider: "nextjs",
    target: "revalidateTag(tag) with one argument",
    kind: "signature_changed",
    summary: "revalidateTag needs a cacheLife profile as its second argument in Next.js 16. The one-argument form is deprecated.",
    migration: "Call `revalidateTag(tag, 'max')`, or use `updateTag(tag)` in a Server Action when readers must see the change at once.",
    sourceUrl: NEXT_16,
    appliesTo: { package: "next", range: ">=16" },
    matchers: [{ type: "ast", pattern: "revalidateTag($TAG)" }],
    verified: true,
  },
  {
    id: "next-16-runtime-config-removed",
    provider: "nextjs",
    target: "serverRuntimeConfig, publicRuntimeConfig and next/config",
    kind: "removed",
    summary: "Next.js 16 removed serverRuntimeConfig and publicRuntimeConfig.",
    migration: "Read environment variables directly: process.env on the server, NEXT_PUBLIC_ variables in the browser.",
    sourceUrl: NEXT_16,
    appliesTo: { package: "next", range: "*" },
    matchers: [
      { type: "ast", rule: { kind: "pair", has: { field: "key", regex: "^(server|public)RuntimeConfig$" } } },
      { type: "string", regex: /^next\/config$/ },
    ],
    verified: true,
  },
  {
    id: "next-16-amp-removed",
    provider: "nextjs",
    target: "AMP support (next/amp, useAmp)",
    kind: "removed",
    summary: "Next.js 16 removed AMP support, including next/amp and the amp config.",
    migration: "Remove AMP pages and the amp config, and serve the regular pages instead.",
    sourceUrl: NEXT_16,
    appliesTo: { package: "next", range: "*" },
    matchers: [{ type: "string", regex: /^next\/amp$/ }, { type: "ast", pattern: "useAmp()" }],
    verified: true,
  },
  {
    id: "next-16-legacy-image",
    provider: "nextjs",
    target: "next/legacy/image and images.domains",
    kind: "deprecated",
    summary: "next/legacy/image and the images.domains config are deprecated in Next.js 16.",
    migration: "Import Image from next/image, and replace images.domains with images.remotePatterns.",
    sourceUrl: NEXT_16,
    appliesTo: { package: "next", range: "*" },
    matchers: [
      { type: "string", regex: /^next\/legacy\/image$/ },
      {
        type: "ast",
        rule: {
          kind: "pair",
          has: { field: "key", regex: "^domains$" },
          inside: { kind: "pair", has: { field: "key", regex: "^images$" }, stopBy: "end" },
        },
      },
    ],
    verified: true,
  },
  {
    id: "next-edge-runtime-deprecated",
    provider: "nextjs",
    target: "export const runtime = 'edge'",
    kind: "deprecated",
    summary:
      "Next.js has deprecated the Edge Runtime. Routes that export `runtime = 'edge'` log a deprecation warning, " +
      "and Cache Components doesn't support the runtime option at all.",
    migration:
      "Remove the runtime export from the page, layout or route. Node.js is the default, so nothing replaces it. " +
      "Move any preferredRegion setting to `regions` in vercel.json.",
    sourceUrl: "https://nextjs.org/docs/messages/edge-runtime-deprecated",
    appliesTo: { package: "next", range: "*" },
    matchers: [{ type: "ast", rule: { pattern: "export const runtime = $V", has: { kind: "string", regex: "edge", stopBy: "end" } } }],
    verified: true,
  },
  {
    id: "next-14-next-font-package",
    provider: "nextjs",
    target: "@next/font package",
    kind: "removed",
    summary: "The @next/font package was removed in Next.js 14 in favour of the built-in next/font.",
    migration: "Import from next/font/google or next/font/local and remove @next/font. The `built-in-next-font` codemod renames imports.",
    sourceUrl: "https://nextjs.org/docs/app/guides/upgrading/version-14",
    replacement: "next/font",
    matchers: [dep("@next/font"), importOf("@next/font")],
    verified: true,
  },
];

export const react: ChangeRecord[] = [
  {
    id: "react-19-reactdom-render",
    provider: "react",
    subject: "react",
    target: "ReactDOM.render, hydrate and unmountComponentAtNode",
    kind: "removed",
    summary: "React 19 removed ReactDOM.render, ReactDOM.hydrate and unmountComponentAtNode.",
    migration:
      "Use `createRoot(el).render(<App />)` and `hydrateRoot(el, <App />)` from react-dom/client, and " +
      "`root.unmount()`. The `react/19/replace-reactdom-render` codemod does this.",
    sourceUrl: REACT_19,
    appliesTo: { package: "react-dom", range: "*" },
    matchers: [
      { type: "ast", pattern: "ReactDOM.render($$$)" },
      { type: "ast", pattern: "ReactDOM.hydrate($$$)" },
      { type: "ast", pattern: "ReactDOM.unmountComponentAtNode($$$)" },
      { type: "ast", pattern: "unmountComponentAtNode($$$)" },
    ],
    codemods: [CODEMODS.reactRecipe],
    verified: true,
  },
  {
    id: "react-19-find-dom-node",
    provider: "react",
    subject: "react",
    target: "findDOMNode",
    kind: "removed",
    summary: "React 19 removed ReactDOM.findDOMNode.",
    migration: "Attach a ref to the element and read `ref.current` instead.",
    sourceUrl: REACT_19,
    appliesTo: { package: "react-dom", range: "*" },
    matchers: [{ type: "ast", pattern: "ReactDOM.findDOMNode($$$)" }, { type: "ast", pattern: "findDOMNode($$$)" }],
    verified: true,
  },
  {
    id: "react-19-string-refs",
    provider: "react",
    target: "string refs (ref=\"name\")",
    kind: "removed",
    summary: "React 19 removed string refs.",
    migration: "Use a ref callback, `ref={(el) => (this.input = el)}`, or useRef / createRef. The `react/19/replace-string-ref` codemod helps.",
    sourceUrl: REACT_19,
    appliesTo: { package: "react", range: "*" },
    matchers: [
      // String refs are read back through this.refs, which only they populate.
      { type: "ast", pattern: "this.refs.$R" },
    ],
    codemods: [CODEMODS.reactRecipe],
    verified: true,
  },
  {
    id: "react-19-prop-types",
    provider: "react",
    target: "propTypes",
    kind: "removed",
    summary: "React 19 no longer checks propTypes. They are silently ignored.",
    migration: "Move prop checking to TypeScript or another type checker, and remove the propTypes assignments.",
    sourceUrl: REACT_19,
    appliesTo: { package: "react", range: "*" },
    matchers: [{ type: "ast", pattern: "$C.propTypes = $V" }],
    codemods: [CODEMODS.reactRecipe],
    verified: true,
  },
  {
    id: "react-19-test-utils-and-create-factory",
    provider: "react",
    target: "react-dom/test-utils and React.createFactory",
    kind: "removed",
    summary: "React 19 removed React.createFactory and everything in react-dom/test-utils except a deprecated act.",
    migration: "Import `act` from react, use @testing-library/react for the other helpers, and write JSX instead of createFactory.",
    sourceUrl: REACT_19,
    appliesTo: { package: "react", range: "*" },
    matchers: [{ type: "string", regex: /^react-dom\/test-utils$/ }, { type: "ast", pattern: "React.createFactory($$$)" }],
    verified: true,
  },
  {
    id: "react-create-react-app-deprecated",
    provider: "react",
    target: "Create React App (react-scripts)",
    kind: "deprecated",
    effectiveDate: "2025-02-14",
    summary: "The React team deprecated Create React App on February 14, 2025. It's in maintenance mode and gets no new features.",
    migration: "Move to a framework such as Next.js or React Router, or to a build tool such as Vite.",
    sourceUrl: "https://react.dev/blog/2025/02/14/sunsetting-create-react-app",
    replacement: "Vite or a framework",
    alternatives: [{ name: "vite", why: "the closest drop-in for a client-only single-page app" }, { name: "next", why: "a framework with routing, server rendering and data fetching" }, { name: "@rsbuild/core", why: "webpack-compatible, so CRA-era config and loaders carry over" }],
    matchers: [dep("react-scripts")],
    verified: true,
  },
];

export const node: ChangeRecord[] = [
  {
    id: "node-20-end-of-life",
    provider: "node",
    subject: "node",
    target: "Node.js 20 and earlier",
    kind: "deprecated",
    effectiveDate: "2026-04-30",
    summary:
      "Node.js 18 reached end of life on April 30, 2025 and Node.js 20 on April 30, 2026. They get no more " +
      "security fixes, and hosts are retiring them (Vercel deprecated Node.js 20 on October 1, 2026).",
    migration:
      "Raise `engines.node` to `>=22`, update `.nvmrc`, Docker base images and CI to Node.js 22 or 24, and run the " +
      "tests. Native addons not built on Node-API need a rebuild.",
    sourceUrl: "https://github.com/nodejs/Release",
    replacement: "Node.js 24 LTS",
    // `engines.node` in package.json; a range that still allows 20 or earlier.
    matchers: [dep("node", "<22.0.0-0")],
    verified: true,
  },
  {
    id: "node-22-crypto-create-cipher",
    provider: "node",
    subject: "node",
    target: "crypto.createCipher and crypto.createDecipher",
    kind: "removed",
    summary:
      "Node.js 22 removed crypto.createCipher and createDecipher (DEP0106). They derived keys with MD5 and no salt.",
    migration:
      "Use `crypto.createCipheriv` / `createDecipheriv` with a key from `crypto.scrypt` and a random salt and IV. " +
      "Data encrypted the old way needs the old derivation once to decrypt.",
    sourceUrl: NODE_DEPRECATIONS,
    matchers: ["createCipher", "createDecipher"].flatMap((f): Matcher[] => [
      { type: "ast", pattern: `crypto.${f}($$$)` },
      { type: "ast", pattern: `${f}($$$)` },
    ]),
    verified: true,
  },
  {
    id: "node-23-util-is-functions",
    provider: "node",
    subject: "node",
    target: "util.isString, util.isFunction and the other util.is* helpers",
    kind: "removed",
    summary: "Node.js 23 removed the util.is* type-check helpers (DEP0045–DEP0058). util.isArray is deprecated too.",
    migration: "Use `typeof x === 'string'`, `Array.isArray(x)`, `x === null`, `x instanceof Date` and so on.",
    sourceUrl: NODE_DEPRECATIONS,
    matchers: [
      {
        type: "ast",
        rule: {
          kind: "member_expression",
          regex: "^util\\.is(Array|Boolean|Buffer|Date|Error|Function|Null|NullOrUndefined|Number|Object|Primitive|RegExp|String|Symbol|Undefined)$",
        },
      },
    ],
    verified: true,
  },
  {
    id: "node-25-fs-rmdir-recursive",
    provider: "node",
    subject: "node",
    target: "fs.rmdir(path, { recursive: true }) and fs.F_OK / R_OK / W_OK / X_OK",
    kind: "removed",
    summary:
      "Node.js 25 removed the recursive option of fs.rmdir (DEP0147) and the fs.F_OK, R_OK, W_OK and X_OK " +
      "constants (DEP0176).",
    migration: "Use `fs.rm(path, { recursive: true, force: true })`, and `fs.constants.R_OK` and friends.",
    sourceUrl: NODE_DEPRECATIONS,
    matchers: [
      callKey("recursive", "rmdir(Sync)?$"),
      { type: "ast", rule: { kind: "member_expression", regex: "^fs\\.[FRWX]_OK$" } },
    ],
    verified: true,
  },
  {
    id: "node-url-parse-deprecated",
    provider: "node",
    subject: "node",
    target: "url.parse() and new Buffer()",
    kind: "deprecated",
    summary:
      "url.parse() is deprecated for application code since Node.js 24 (DEP0169): its parsing isn't standard and " +
      "has security issues. The Buffer constructor is deprecated too (DEP0005).",
    migration: "Use `new URL(input)` instead of url.parse, and `Buffer.from` / `Buffer.alloc` instead of `new Buffer`.",
    sourceUrl: NODE_DEPRECATIONS,
    matchers: [{ type: "ast", pattern: "url.parse($$$)" }, { type: "ast", pattern: "new Buffer($$$)" }],
    verified: true,
  },
  {
    id: "node-punycode-deprecated",
    provider: "node",
    subject: "node",
    target: "the node:punycode module",
    kind: "deprecated",
    summary:
      "The built-in punycode module is deprecated (DEP0040), and Node.js 21+ warns when application code loads it. " +
      "`require('punycode')` gets the built-in module even when the npm punycode package is installed.",
    migration:
      "Use `url.domainToASCII` / `domainToUnicode` for hostnames, or install the punycode package and import it as " +
      "`punycode/` (trailing slash) so the userland copy loads.",
    sourceUrl: NODE_DEPRECATIONS,
    matchers: [
      {
        type: "ast",
        rule: {
          kind: "string",
          regex: `^["'\`](node:)?punycode["'\`]$`,
          inside: {
            any: [
              { kind: "import_statement" },
              { kind: "export_statement" },
              { kind: "call_expression", has: { field: "function", regex: "^(require|import)$" } },
            ],
            stopBy: "end",
          },
        },
      },
    ],
    verified: true,
  },
  {
    id: "node-25-slowbuffer-removed",
    provider: "node",
    subject: "node",
    target: "buffer.SlowBuffer",
    kind: "removed",
    summary: "Node.js 25 removed the SlowBuffer class (DEP0030), after a runtime deprecation in Node.js 24.",
    migration: "Use `Buffer.allocUnsafeSlow(size)`.",
    sourceUrl: NODE_DEPRECATIONS,
    matchers: [
      { type: "ast", pattern: "new SlowBuffer($$$)" },
      { type: "ast", pattern: "SlowBuffer($$$)" },
      { type: "ast", pattern: "$B.SlowBuffer" },
    ],
    verified: true,
  },
];

export const platforms: ChangeRecord[] = [
  {
    id: "aws-sdk-v2-end-of-support",
    provider: "aws",
    target: "aws-sdk (AWS SDK for JavaScript v2)",
    kind: "deprecated",
    effectiveDate: "2025-09-08",
    summary: "AWS SDK for JavaScript v2 reached end of support on September 8, 2025, and gets no more updates, security fixes included.",
    migration:
      "Move to v3's modular clients, e.g. `@aws-sdk/client-s3` with `new S3Client({})` and `client.send(new GetObjectCommand(...))`. " +
      "AWS's `aws-sdk-js-codemod` automates much of it.",
    sourceUrl: "https://aws.amazon.com/blogs/developer/announcing-end-of-support-for-aws-sdk-for-javascript-v2/",
    replacement: "@aws-sdk/client-*",
    matchers: [dep("aws-sdk"), importOf("aws-sdk")],
    verified: true,
  },
  deprecatedPackage(
    "vercel-postgres-deprecated",
    "vercel",
    "@vercel/postgres",
    "@neondatabase/serverless",
    "Vercel Postgres is no longer offered, and @vercel/postgres is deprecated. Existing databases moved to Neon.",
    "Switch to Neon's serverless driver (@neondatabase/serverless), or another Postgres from the Vercel Marketplace.",
    { verified: true, sourceUrl: "https://vercel.com/docs/postgres", alternatives: [{ name: "postgres", why: "postgres.js: fast, tagged-template SQL for any Postgres" }, { name: "pg", why: "node-postgres, the most widely used Postgres client" }] }),
  deprecatedPackage(
    "vercel-kv-deprecated",
    "vercel",
    "@vercel/kv",
    "@upstash/redis",
    "Vercel KV is deprecated. Existing stores moved to Upstash Redis.",
    "Switch to @upstash/redis with the Upstash Redis integration's environment variables.", { verified: true, alternatives: [{ name: "redis", why: "the official Redis client, for any Redis from the Vercel Marketplace" }, { name: "ioredis", why: "a full-featured Redis client with cluster support" }] }),
  {
    ...deprecatedPackage(
      "vercel-edge-config-renamed",
      "vercel",
      "@vercel/edge-config",
      "@vercel/global-config",
      "Edge Config is now Global Config, and its SDK is @vercel/global-config. @vercel/edge-config still works with no removal date, but it only reads EDGE_CONFIG, so it can't read a store connected after the rename.",
      "Install @vercel/global-config and update the imports; it's a drop-in replacement. It reads GLOBAL_CONFIG and falls back to EDGE_CONFIG, so existing stores keep working.",
      { sourceUrl: "https://vercel.com/docs/global-config/migration-guide", verified: true },
    ),
    kind: "renamed",
  },
  {
    id: "clerk-v6-auth-middleware-removed",
    provider: "clerk",
    target: "authMiddleware() and synchronous auth()",
    kind: "removed",
    summary:
      "@clerk/nextjs v6 removed authMiddleware, redirectToSignIn and redirectToSignUp, and made auth() and " +
      "clerkClient() async.",
    migration:
      "Use `clerkMiddleware()` from @clerk/nextjs/server, `await auth()`, `await auth.protect()` and " +
      "`await clerkClient()`.",
    sourceUrl: "https://clerk.com/docs/upgrade-guides/nextjs/v6",
    appliesTo: { package: "@clerk/nextjs", range: "*" },
    matchers: [
      { type: "ast", pattern: "authMiddleware($$$)" },
      { type: "ast", pattern: "auth().$M" },
      { type: "ast", rule: { kind: "variable_declarator", has: { field: "value", pattern: "auth()" } } },
    ],
    verified: true,
  },
  deprecatedPackage(
    "supabase-auth-helpers-deprecated",
    "supabase",
    "@supabase/auth-helpers-nextjs",
    "@supabase/ssr",
    "The Supabase Auth Helpers are no longer supported. @supabase/ssr replaces them for every framework.",
    "Install @supabase/ssr and create clients with `createServerClient` and `createBrowserClient`, following Supabase's migration guide.",
    { verified: true, sourceUrl: "https://supabase.com/docs/guides/auth/auth-helpers" },
  ),
  deprecatedPackage(
    "supabase-auth-helpers-react-deprecated",
    "supabase",
    "@supabase/auth-helpers-react",
    "@supabase/ssr",
    "@supabase/auth-helpers-react is no longer supported.",
    "Move to @supabase/ssr and read the session from the Supabase client.",
    { verified: true },
  ),
  {
    id: "supabase-auth-helpers-other-frameworks-deprecated",
    provider: "supabase",
    target: "@supabase/auth-helpers-sveltekit, -remix and -shared",
    kind: "deprecated",
    summary:
      "The SvelteKit, Remix and shared Supabase Auth Helpers are deprecated and no longer supported. @supabase/ssr " +
      "replaces them for every framework.",
    migration:
      "Install @supabase/ssr and create clients with `createServerClient` (reading and writing cookies through the " +
      "framework's request and response) and `createBrowserClient`, following Supabase's migration guide.",
    sourceUrl: "https://supabase.com/docs/guides/auth/auth-helpers",
    replacement: "@supabase/ssr",
    matchers: ["sveltekit", "remix", "shared"].flatMap((f) => [dep(`@supabase/auth-helpers-${f}`), importOf(`@supabase/auth-helpers-${f}`)]),
    verified: true,
  },
  {
    id: "prisma-7-use-middleware-removed",
    provider: "prisma",
    target: "prisma.$use() middleware",
    kind: "removed",
    summary: "Prisma ORM 7 removed the $use client middleware API.",
    migration: "Rewrite each middleware as a Client Extension with `prisma.$extends({ query: { ... } })`.",
    sourceUrl: "https://www.prisma.io/docs/orm/more/upgrade-guides/upgrading-versions/upgrading-to-prisma-7",
    appliesTo: { package: "@prisma/client", range: "*" },
    matchers: [{ type: "ast", pattern: "$P.$use($$$)" }],
    verified: true,
  },
  {
    id: "prisma-7-upgrade",
    provider: "prisma",
    target: "Prisma ORM 6 and earlier",
    kind: "new_version",
    summary:
      "Prisma ORM 7 needs the prisma-client generator with an explicit output path, a driver adapter for every " +
      "database, prisma.config.ts for connection URLs, ESM, and Node.js 20.19+. It no longer loads .env files.",
    migration:
      "Follow the Prisma 7 upgrade guide: switch the generator, add the driver adapter package (e.g. @prisma/adapter-pg), " +
      "move datasource URLs to prisma.config.ts, and load env vars with dotenv.",
    sourceUrl: "https://www.prisma.io/docs/orm/more/upgrade-guides/upgrading-versions/upgrading-to-prisma-7",
    appliesTo: { package: "@prisma/client", range: "<7" },
    matchers: [dep("@prisma/client", "<7")],
    verified: true,
  },
  {
    id: "express-5-removed-apis",
    provider: "express",
    target: "app.del, req.param, res.sendfile, res.json(obj, status) and res.send(body, status)",
    kind: "signature_changed",
    summary: "Express 5 removed several Express 4 APIs. Calling them throws.",
    migration:
      "Use `app.delete`, read `req.params` / `req.body` / `req.query` directly, `res.sendFile`, " +
      "`res.status(code).json(body)` and `res.sendStatus(code)`.",
    sourceUrl: "https://expressjs.com/en/guide/migrating-5.html",
    appliesTo: { package: "express", range: "<5" },
    matchers: [
      { type: "ast", pattern: "app.del($$$)" },
      { type: "ast", pattern: "router.del($$$)" },
      { type: "ast", pattern: "req.param($$$)" },
      { type: "ast", pattern: "res.sendfile($$$)" },
      { type: "ast", pattern: "res.json($A, $B)" },
      { type: "ast", pattern: "res.send($A, $B)" },
      { type: "ast", rule: { kind: "member_expression", regex: "^req\\.accepts(Charset|Encoding|Language)$" } },
    ],
    category: "framework",
    codemods: [CODEMODS.expressRecipe],
    verified: true,
  },
  {
    id: "express-5-route-wildcards",
    provider: "express",
    target: "unnamed * wildcards in route paths",
    kind: "signature_changed",
    summary: "Express 5 needs named wildcards: `/*` becomes `/*splat`, and `?` optional parameters become braces.",
    migration: "Rename wildcards (`/*splat`, or `/{*splat}` to also match the root) and rewrite `/:file.:ext?` as `/:file{.:ext}`.",
    sourceUrl: "https://expressjs.com/en/guide/migrating-5.html",
    appliesTo: { package: "express", range: "<5" },
    matchers: [
      {
        type: "ast",
        rule: {
          kind: "string",
          regex: String.raw`^["'](/[^"']*)?/\*["']$|^["']\*["']$`,
          inside: {
            kind: "call_expression",
            has: { field: "function", regex: String.raw`^(app|router)\.(get|post|put|patch|delete|all|use)$` },
            stopBy: "end",
          },
        },
      },
    ],
    category: "framework",
    verified: true,
  },
  {
    id: "firebase-dynamic-links-shutdown",
    provider: "firebase",
    target: "Firebase Dynamic Links",
    kind: "removed",
    effectiveDate: "2025-08-25",
    summary: "Firebase Dynamic Links shut down on August 25, 2025. page.link URLs no longer resolve.",
    migration:
      "Use App Links (Android) and Universal Links (iOS) for deep links, or a third-party linking provider for " +
      "the rest of the features.",
    sourceUrl: "https://firebase.google.com/support/dynamic-links-faq",
    replacement: "App Links / Universal Links",
    subject: "firebase/dynamic-links",
    matchers: [
      { type: "string", regex: /\.page\.link\b/ },
      importOf("firebase/dynamic-links"),
      dep("@react-native-firebase/dynamic-links"),
    ],
    verified: true,
  },
  {
    id: "firebase-v8-namespaced-api",
    provider: "firebase",
    target: "Firebase JS SDK v8 (namespaced API)",
    kind: "deprecated",
    summary:
      "Firebase JS SDK v9 (August 2021) replaced the namespaced API (`firebase.auth()`, `firebase.firestore()`) " +
      "with tree-shakable functions. v8 gets only emergency security fixes, the last in January 2022.",
    migration:
      "Upgrade firebase and move to the modular API: `import { getAuth } from 'firebase/auth'`, " +
      "`getAuth(app)` instead of `firebase.auth()`. The `firebase/compat/*` imports run v8-style code on newer " +
      "versions while you migrate.",
    sourceUrl: "https://firebase.google.com/docs/web/modular-upgrade",
    appliesTo: { package: "firebase", range: "<9.0.0" },
    matchers: [dep("firebase", "<9.0.0")],
    verified: true,
  },
  {
    id: "firebase-compat-imports",
    provider: "firebase",
    target: "firebase/compat imports",
    kind: "deprecated",
    summary:
      "The `firebase/compat/*` libraries keep v8-style namespaced code running on the modular SDK. Firebase calls " +
      "them a temporary migration step, and they have little to no size or performance advantage over v8.",
    migration:
      "Move each compat import to the modular API: `import { getFirestore, doc, getDoc } from 'firebase/firestore'` " +
      "instead of `firebase.firestore().doc(...).get()`.",
    sourceUrl: "https://firebase.google.com/docs/web/modular-upgrade",
    appliesTo: { package: "firebase", range: ">=9.0.0" },
    matchers: [importOf("firebase/compat")],
    verified: true,
  },
  {
    id: "mongoose-7-callbacks-removed",
    provider: "mongoose",
    target: "Mongoose 6 and earlier (callback APIs)",
    kind: "new_version",
    summary:
      "Mongoose 7 removed callback support from model, query and connection functions, along with " +
      "`Model.remove()` and `Document.remove()`. Code on 6 or earlier needs changes before it can upgrade.",
    migration:
      "Replace callbacks with `await` (`const doc = await Model.findOne(...)`), `remove()` with `deleteOne()` / " +
      "`deleteMany()`, and set `mongoose.set('strictQuery', ...)` explicitly. Then upgrade to the current major.",
    sourceUrl: "https://mongoosejs.com/docs/migrating_to_7.html",
    appliesTo: { package: "mongoose", range: "<7.0.0" },
    matchers: [dep("mongoose", "<7.0.0")],
    verified: true,
  },
  {
    id: "next-auth-maintenance",
    provider: "auth.js",
    target: "next-auth (Auth.js)",
    kind: "deprecated",
    summary:
      "Auth.js, the maintainers of next-auth, became part of Better Auth in September 2025. next-auth keeps " +
      "getting security fixes, and new projects are pointed at Better Auth.",
    migration:
      "Nothing breaks today. When you next touch auth, follow Better Auth's NextAuth migration guide: it maps " +
      "providers, session handling and the database tables.",
    sourceUrl: "https://www.better-auth.com/docs/guides/next-auth-migration-guide",
    replacement: "better-auth",
    appliesTo: { package: "next-auth", range: "*" },
    matchers: [dep("next-auth")],
    verified: true,
  },
  {
    id: "apollo-server-v3-end-of-life",
    provider: "apollo",
    target: "apollo-server (Apollo Server 2 and 3)",
    kind: "deprecated",
    effectiveDate: "2024-10-22",
    summary: "Apollo Server 2 and 3 are end-of-life (since October 22, 2023 and October 22, 2024).",
    migration: "Move to @apollo/server v5 and its framework integrations.",
    sourceUrl: npmPage("apollo-server"),
    replacement: "@apollo/server",
    alternatives: [{ name: "graphql-yoga", why: "a spec-compliant GraphQL server that runs on any JavaScript runtime" }],
    matchers: [dep("apollo-server"), dep("apollo-server-express"), importOf("apollo-server")],
    verified: true,
  },
  {
    id: "apollo-server-v4-end-of-life",
    provider: "apollo",
    target: "@apollo/server v4",
    kind: "deprecated",
    effectiveDate: "2026-01-26",
    summary: "Apollo Server 4 is end-of-life since January 26, 2026.",
    migration: "Upgrade @apollo/server to v5. On a supported Node.js version it's a small change.",
    sourceUrl: "https://www.apollographql.com/docs/apollo-server/previous-versions",
    appliesTo: { package: "@apollo/server", range: "<5" },
    replacement: "@apollo/server v5",
    matchers: [dep("@apollo/server", "<5")],
    verified: true,
  },
  deprecatedPackage(
    "subscriptions-transport-ws-deprecated",
    "apollo",
    "subscriptions-transport-ws",
    "graphql-ws",
    "subscriptions-transport-ws is no longer maintained.",
    "Move GraphQL subscriptions to graphql-ws on both server and client.", { verified: true, alternatives: [{ name: "graphql-sse", why: "subscriptions over Server-Sent Events, with no WebSocket server to run" }] }),
];

/** Widely used packages their maintainers have deprecated, per their npm notices. */
export const npmPackages: ChangeRecord[] = [
  deprecatedPackage("npm-request-deprecated", "npm", "request", "fetch", "request is deprecated and unmaintained.", "Use the built-in fetch (Node.js 18+), or undici, got or axios.", { verified: true, alternatives: [{ name: "undici", why: "the engine behind Node's fetch, with pooling, proxies and request mocking" }, { name: "got", why: "retries, hooks and streams for Node.js" }, { name: "axios", why: "the same API in the browser and Node.js" }, { name: "ky", why: "a small wrapper around fetch with retries and JSON helpers" }] }),
  deprecatedPackage("npm-node-sass-deprecated", "npm", "node-sass", "sass", "Node Sass is no longer supported.", "Switch to sass or sass-embedded. Most projects only change the dependency.", { verified: true, alternatives: [{ name: "sass-embedded", why: "the same Dart Sass, run as a native binary for faster builds" }] }),
  deprecatedPackage("npm-tslint-deprecated", "npm", "tslint", "typescript-eslint", "TSLint is deprecated in favour of ESLint.", "Move to ESLint with typescript-eslint; tslint-to-eslint-config converts the config.", { verified: true, alternatives: [{ name: "@biomejs/biome", why: "lints and formats in one fast tool, with no plugins to wire up" }, { name: "oxlint", why: "a very fast linter to run alongside or instead of ESLint" }] }),
  deprecatedPackage("npm-babel-eslint-deprecated", "npm", "babel-eslint", "@babel/eslint-parser", "babel-eslint was renamed to @babel/eslint-parser and gets no more updates.", "Install @babel/eslint-parser and set it as the parser in your ESLint config.", { verified: true, alternatives: [{ name: "typescript-eslint", why: "the parser to use instead if the code is TypeScript" }] }),
  deprecatedPackage("npm-crypto-js-discontinued", "npm", "crypto-js", "node:crypto / Web Crypto", "Active development of CryptoJS has been discontinued.", "Use node:crypto on the server and the Web Crypto API (crypto.subtle) in browsers.", { verified: true, alternatives: [{ name: "@noble/hashes", why: "audited, dependency-free hashes and HMAC in pure JavaScript" }, { name: "@noble/ciphers", why: "audited AES and ChaCha20 in pure JavaScript" }] }),
  deprecatedPackage("npm-types-next-stub", "npm", "@types/next", "next", "@types/next is a stub: next ships its own types.", "Remove @types/next from your dependencies.", { verified: true }),
  {
    ...deprecatedPackage("npm-uuid-10-unsupported", "npm", "uuid", "uuid 11+", "uuid 10 and below are no longer supported.", "Upgrade uuid: the latest for ESM code, or v11 for CommonJS. Or use crypto.randomUUID() for v4 IDs.", { verified: true, alternatives: [{ name: "crypto.randomUUID()", why: "built into Node.js and browsers for v4 IDs, no dependency" }, { name: "nanoid", why: "shorter, URL-safe IDs when they needn't be UUIDs" }] }),
    target: "uuid 10 and earlier",
    matchers: [dep("uuid", "<11")],
    appliesTo: { package: "uuid", range: "<11" },
  },
  {
    ...deprecatedPackage("npm-core-js-old", "npm", "core-js", "core-js 3.23.3+", "core-js below 3.23.3 is unmaintained, and its feature detection can slow pages down up to 100x.", "Upgrade core-js to the latest 3.x.", { verified: true }),
    target: "core-js before 3.23.3",
    matchers: [dep("core-js", "<3.23.3")],
    appliesTo: { package: "core-js", range: "<3.23.3" },
  },
  {
    ...deprecatedPackage("npm-eslint-8-end-of-life", "npm", "eslint", "eslint 10+", "ESLint 8 is no longer supported.", "Upgrade to ESLint 10 (ESLint 9 is end-of-life too) and move .eslintrc to an eslint.config.js flat config.", { verified: true, sourceUrl: "https://eslint.org/version-support", alternatives: [{ name: "@biomejs/biome", why: "lints and formats in one fast tool" }, { name: "oxlint", why: "a very fast linter that covers most common ESLint rules" }] }),
    target: "eslint 8 and earlier",
    matchers: [dep("eslint", "<9")],
    appliesTo: { package: "eslint", range: "<9" },
  },
  {
    ...deprecatedPackage("npm-eslint-9-end-of-life", "npm", "eslint", "eslint 10+", "ESLint 9 reached end of life on August 6, 2026.", "Upgrade to ESLint 10, following its migration guide. ESLint 9 already uses flat config.", { verified: true, sourceUrl: "https://eslint.org/version-support", alternatives: [{ name: "@biomejs/biome", why: "lints and formats in one fast tool" }, { name: "oxlint", why: "a very fast linter that covers most common ESLint rules" }] }),
    target: "eslint 9",
    matchers: [dep("eslint", ">=9 <10")],
    appliesTo: { package: "eslint", range: ">=9 <10" },
  },
  deprecatedPackage(
    "npm-request-promise-deprecated", "npm", "request-promise", "fetch",
    "request-promise is deprecated because the request package it wraps is deprecated.",
    "Use the built-in fetch (Node.js 18+), or undici, got or axios. request-promise-native and request-promise-any are deprecated for the same reason.",
    { verified: true, alternatives: [{ name: "got", why: "promise-based, with retries, hooks and streams" }, { name: "axios", why: "the same API in the browser and Node.js" }, { name: "undici", why: "the engine behind Node's fetch, with pooling and proxies" }] },
  ),
  deprecatedPackage(
    "npm-csurf-deprecated", "npm", "csurf", "csrf-csrf",
    "csurf is archived and no longer maintained by the Express team.",
    "Use a maintained CSRF middleware such as csrf-csrf (double-submit cookie) or csrf-sync (synchronizer token), and set SameSite on session cookies.",
    { verified: true, alternatives: [{ name: "csrf-sync", why: "the synchronizer-token pattern, for apps with server-side sessions" }] },
  ),
  deprecatedPackage(
    "npm-babel-polyfill-deprecated", "npm", "@babel/polyfill", "core-js",
    "@babel/polyfill is deprecated in favour of including core-js and regenerator-runtime directly.",
    "Remove @babel/polyfill. Set `useBuiltIns: 'usage'` with `corejs: 3` in @babel/preset-env, or import `core-js/stable` (and `regenerator-runtime/runtime` if you transpile generators) at the entry point.",
    { verified: true },
  ),
  deprecatedPackage(
    "npm-popper-js-v1-deprecated", "npm", "popper.js", "@popperjs/core",
    "popper.js is Popper v1, kept only for legacy use. Popper v2 is published as @popperjs/core.",
    "Install @popperjs/core and switch `new Popper(ref, el, opts)` to `createPopper(ref, el, opts)`. Bootstrap 5 and newer Tippy releases use @popperjs/core already.",
    { verified: true, alternatives: [{ name: "@floating-ui/dom", why: "Popper's successor from the same authors, smaller and modular" }] },
  ),
  {
    ...deprecatedPackage(
      "npm-hapi-joi-renamed", "npm", "@hapi/joi", "joi",
      "@hapi/joi is deprecated: the package moved back to the joi name.",
      "Replace @hapi/joi with joi and update the imports.",
      { verified: true },
    ),
    kind: "renamed",
  },
  deprecatedPackage(
    "npm-openai-edge-deprecated", "npm", "openai-edge", "openai",
    "openai-edge is deprecated: the official OpenAI SDK now runs on edge runtimes.",
    "Install openai and use `new OpenAI()` with `client.chat.completions.create(...)` (or the Responses API) instead of openai-edge's Configuration and OpenAIApi.",
    { verified: true },
  ),
  deprecatedPackage(
    "npm-google-maps-services-deprecated", "google", "@google/maps", "@googlemaps/google-maps-services-js",
    "@google/maps, the Node.js client for Google Maps web services, is deprecated.",
    "Install @googlemaps/google-maps-services-js and use `new Client({})` with methods such as `client.geocode({ params: { address, key } })`, which return promises.",
    { verified: true },
  ),
  deprecatedPackage(
    "npm-material-ui-v4-deprecated", "mui", "@material-ui/core", "@mui/material",
    "Material UI v4 (@material-ui/core, @material-ui/lab, @material-ui/styles) hasn't had active development since September 2021 and its packages are deprecated on npm.",
    "Upgrade to v5+ under the @mui scope (@mui/material, @mui/lab, @mui/icons-material) following MUI's v4 migration guide; its codemods rename most imports.",
    {
      verified: true,
      sourceUrl: "https://mui.com/material-ui/migration/migration-v4/",
      matchers: ["core", "lab", "styles"].flatMap((p) => [dep(`@material-ui/${p}`), importOf(`@material-ui/${p}`)]),
      appliesTo: undefined,
    },
  ),
  deprecatedPackage(
    "npm-react-beautiful-dnd-deprecated", "atlassian", "react-beautiful-dnd", "@atlaskit/pragmatic-drag-and-drop",
    "Atlassian deprecated react-beautiful-dnd on npm in October 2024 and has archived the repository.",
    "Atlassian recommends migrating to Pragmatic drag and drop by hand. It also lists moving to a maintained fork such as @hello-pangea/dnd.",
    {
      verified: true,
      sourceUrl: "https://github.com/atlassian/react-beautiful-dnd/issues/2672",
      alternatives: [
        { name: "@hello-pangea/dnd", why: "a maintained continuation of react-beautiful-dnd" },
        { name: "@dnd-kit/core", why: "a modern, accessible drag-and-drop toolkit for React" },
      ],
    },
  ),
  {
    id: "sentry-raven-deprecated",
    provider: "sentry",
    target: "raven and raven-js",
    kind: "deprecated",
    summary: "raven (Node.js) and raven-js (browser) are Sentry's old SDKs and are deprecated.",
    migration: "Install @sentry/node or @sentry/browser and call `Sentry.init({ dsn })`; `Raven.captureException` becomes `Sentry.captureException`.",
    sourceUrl: npmPage("raven-js"),
    replacement: "@sentry/node / @sentry/browser",
    matchers: [dep("raven"), dep("raven-js"), importOf("raven-js")],
    verified: true,
  },
];

/** Frameworks and libraries whose versions have reached end of life or maintenance mode. */
export const frameworks: ChangeRecord[] = [
  {
    id: "vue-2-end-of-life",
    provider: "vue",
    target: "Vue 2",
    kind: "deprecated",
    effectiveDate: "2023-12-31",
    summary: "Vue 2 reached end of life on December 31, 2023 and gets no more updates or security fixes.",
    migration:
      "Upgrade to Vue 3. The migration build (@vue/compat) runs Vue 2 code on Vue 3 and warns about each " +
      "incompatibility; move Vuex to Pinia and Vue Router to v4 along the way.",
    sourceUrl: "https://v2.vuejs.org/lts/",
    appliesTo: { package: "vue", range: "<3" },
    replacement: "vue 3",
    matchers: [dep("vue", "<3")],
    verified: true,
  },
  {
    id: "angularjs-end-of-life",
    provider: "angular",
    target: "AngularJS (angular 1.x)",
    kind: "deprecated",
    summary: "AngularJS support officially ended in January 2022. The angular package is deprecated on npm.",
    migration: "Move to Angular (@angular/core) or another maintained framework. Angular's upgrade module can run both side by side during the move.",
    sourceUrl: "https://docs.angularjs.org/misc/version-support-status",
    replacement: "@angular/core",
    matchers: [dep("angular")],
    verified: true,
  },
  {
    id: "moment-maintenance-mode",
    provider: "moment",
    target: "moment",
    kind: "new_version",
    summary: "Moment.js is a legacy project in maintenance mode. It still works, but won't get new features.",
    migration:
      "Nothing breaks. Moment's maintainers discourage it for new projects; Luxon, Day.js and the built-in Intl APIs " +
      "are the alternatives they mention.",
    sourceUrl: "https://momentjs.com/news/",
    appliesTo: { package: "moment", range: "*" },
    matchers: [dep("moment")],
    verified: true,
  },
];
