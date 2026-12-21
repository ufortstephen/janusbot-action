import type { ChangeRecord, Codemod, Matcher } from "../types.ts";

/*
 * Framework migrations: Next.js 14 → 15 → 16, React 18 → 19, ESLint flat config, Express 4 → 5 and Tailwind CSS
 * v3 → v4. Where the framework ships an official codemod, the fixer runs it in the sandbox before the agent cleans
 * up. Migrations too big for one safe PR are `scope: "issue"` and become an issue with the plan. Each was checked
 * against the official upgrade guide on 2026-11-10.
 */

const NEXT_15 = "https://nextjs.org/docs/app/guides/upgrading/version-15";
const NEXT_16 = "https://nextjs.org/docs/app/guides/upgrading/version-16";
const NEXT_CODEMODS = "https://nextjs.org/docs/app/guides/upgrading/codemods";
const REACT_19 = "https://react.dev/blog/2024/04/25/react-19-upgrade-guide";
const ESLINT_FLAT = "https://eslint.org/docs/latest/use/configure/migration-guide";
const ESLINT_9 = "https://eslint.org/docs/latest/use/migrate-to-9.0.0";
const ESLINT_10 = "https://eslint.org/docs/latest/use/migrate-to-10.0.0";
const EXPRESS_5 = "https://expressjs.com/en/guide/migrating-5.html";
const TAILWIND_4 = "https://tailwindcss.com/docs/upgrade-guide";

const nextCodemod = (name: string, description: string): Codemod => ({
  command: `npx --yes @next/codemod@latest ${name} .`,
  description,
  sourceUrl: `${NEXT_CODEMODS}#${name}`,
});

export const CODEMODS = {
  nextUpgrade: {
    command: "npx --yes @next/codemod@canary upgrade latest",
    description: "Upgrades next, react and react-dom and runs the Next.js codemods for the versions in between.",
    sourceUrl: `${NEXT_CODEMODS}#upgrade`,
  },
  reactRecipe: {
    command: "npx --yes codemod@latest react/19/migration-recipe",
    description:
      "Runs the React 19 codemods: replace-reactdom-render, replace-string-ref, replace-act-import, replace-use-form-state and prop-types-typescript.",
    sourceUrl: `${REACT_19}#run-all-react-19-codemods`,
  },
  reactTypes: {
    command: "npx --yes types-react-codemod@latest preset-19 .",
    description: "Updates code for the React 19 TypeScript type changes (useRef arguments, ReactElement props, the JSX namespace).",
    sourceUrl: `${REACT_19}#removed-deprecated-typescript-types`,
  },
  eslintConfig: {
    // The migrator takes the config file as its argument; it handles JSON and YAML eslintrc files well, .eslintrc.js less so.
    command:
      "for f in .eslintrc.json .eslintrc .eslintrc.yaml .eslintrc.yml .eslintrc.cjs .eslintrc.js; do if [ -f \"$f\" ]; then npx --yes @eslint/migrate-config \"$f\"; break; fi; done",
    description: "Writes an eslint.config.mjs flat config from the repo's eslintrc file.",
    sourceUrl: `${ESLINT_FLAT}#migrate-your-config-file`,
  },
  expressRecipe: {
    command: "npx --yes codemod@latest @expressjs/v5-migration-recipe",
    description:
      "Runs the Express 5 codemods: route-del-to-delete, pluralize-method-names, explicit-request-params, status-send-order, redirect-arg-order, back-redirect-deprecated, camelcase-sendfile and the express.static option changes.",
    sourceUrl: `${EXPRESS_5}#express-5-codemods`,
  },
  nextAsyncRequestApi: {
    command: "npx --yes @next/codemod@latest next-async-request-api .",
    description: "Awaits cookies(), headers(), draftMode(), params and searchParams, or wraps them where it can't.",
    sourceUrl: `${NEXT_CODEMODS}#next-async-request-api`,
  },
  nextMiddlewareToProxy: {
    command: "npx --yes @next/codemod@latest middleware-to-proxy .",
    description: "Renames middleware.ts to proxy.ts and the middleware export to proxy.",
    sourceUrl: NEXT_CODEMODS,
  },
  tailwindUpgrade: {
    command: "npx --yes @tailwindcss/upgrade",
    description: "Moves dependencies, the config file and template classes to Tailwind CSS v4. Needs Node.js 20 or later.",
    sourceUrl: `${TAILWIND_4}#using-the-upgrade-tool`,
  },
} satisfies Record<string, Codemod>;

const dep = (name: string, range: string): Matcher => ({ type: "dependency", package: name, range });
const NEXT_CONFIG = /(^|\/)next\.config\.(js|mjs|cjs|ts|mts)$/;
const PACKAGE_JSON = /(^|\/)package\.json$/;
const JS_SOURCE = /\.(m|c)?(j|t)sx?$/;
/** Files that hold class names: templates and components. */
/** Templates and source, where class attributes are, and stylesheets, where @apply is. */
const TEMPLATES = /\.(html?|vue|svelte|astro|(m|c)?(j|t)sx?|php|erb|hbs|css|scss|sass|less|pcss)$/;

export const nextjsMigrations: ChangeRecord[] = [
  {
    id: "next-15-upgrade",
    provider: "nextjs",
    category: "framework",
    target: "Next.js 14 and earlier",
    kind: "new_version",
    summary:
      "Next.js 15 needs React 19, makes cookies(), headers(), draftMode(), params and searchParams asynchronous, stops " +
      "caching fetch requests, GET route handlers and client router page segments by default, removes `geo` and `ip` " +
      "from NextRequest, and errors on `runtime = 'experimental-edge'`.",
    migration:
      "Run the upgrade codemod, then review every caching change by hand: add `cache: 'force-cache'` or " +
      "`export const dynamic = 'force-static'` where a route relied on the old defaults. Next.js 16 follows with more " +
      "removals, so plan both steps together.",
    sourceUrl: NEXT_15,
    appliesTo: { package: "next", range: "<15.0.0" },
    upgrade: { package: "next", to: "^15.0.0" },
    codemods: [CODEMODS.nextUpgrade],
    // React 19 plus new caching defaults that tests rarely cover: a person should drive this one.
    scope: "issue",
    plan: [
      "Upgrade Node.js to 18.18 or later, then run `npx @next/codemod@canary upgrade latest` on a branch. It bumps next, react and react-dom and offers the Next.js 15 and React 19 codemods.",
      "Run `npx @next/codemod@latest next-async-request-api .` if the upgrade didn't, and await cookies(), headers(), draftMode(), params and searchParams where the codemod left `UnsafeUnwrapped` casts.",
      "Replace `request.geo` and `request.ip` with `geolocation(request)` and `ipAddress(request)` from @vercel/functions (codemod: next-request-geo-ip).",
      "Change `export const runtime = 'experimental-edge'` to `'edge'` (codemod: app-dir-runtime-config-experimental-edge).",
      "Rename `experimental.serverComponentsExternalPackages` to `serverExternalPackages` and `experimental.bundlePagesExternals` to `bundlePagesRouterDependencies` in next.config.",
      "Decide which fetch calls and GET route handlers should stay cached and opt them in with `cache: 'force-cache'` or `export const dynamic = 'force-static'`. Set `experimental.staleTimes` if the client router cache behaviour matters.",
      "Work through the React 19 changes (see the React 19 upgrade guide), then run the build, tests and a manual pass over pages that read cookies or headers.",
    ],
    matchers: [dep("next", "<15.0.0")],
    verified: true,
  },
  {
    id: "next-15-request-geo-ip-removed",
    provider: "nextjs",
    category: "framework",
    target: "NextRequest geo and ip",
    kind: "removed",
    summary: "Next.js 15 removed the `geo` and `ip` properties from NextRequest; the hosting provider supplies them instead.",
    migration: "On Vercel, use `geolocation(request)` and `ipAddress(request)` from @vercel/functions. The `next-request-geo-ip` codemod does this.",
    sourceUrl: `${NEXT_15}#nextrequest-geolocation`,
    appliesTo: { package: "next", range: "*" },
    codemods: [nextCodemod("next-request-geo-ip", "Replaces request.geo and request.ip with the @vercel/functions helpers.")],
    matchers: [
      {
        type: "ast",
        rule: {
          kind: "member_expression",
          regex: "^(req|request)\\.(geo|ip)$",
          // Only in files that use NextRequest; Express and Node requests have their own `ip`.
          inside: { kind: "program", has: { kind: "import_statement", regex: "next/server", stopBy: "end" }, stopBy: "end" },
        },
      },
    ],
    verified: true,
  },
  {
    id: "next-15-experimental-edge-runtime",
    provider: "nextjs",
    category: "framework",
    target: "export const runtime = 'experimental-edge'",
    kind: "removed",
    summary: "Next.js 15 errors when a route segment sets `runtime = 'experimental-edge'`.",
    migration: "Set `runtime = 'edge'`, or remove the export to use Node.js (the edge runtime is itself deprecated now).",
    sourceUrl: `${NEXT_15}#runtime-configuration-breaking-change`,
    appliesTo: { package: "next", range: "*" },
    codemods: [nextCodemod("app-dir-runtime-config-experimental-edge", "Rewrites experimental-edge to edge.")],
    matchers: [{ type: "ast", rule: { pattern: "export const runtime = $V", has: { kind: "string", regex: "experimental-edge", stopBy: "end" } } }],
    verified: true,
  },
  {
    id: "next-15-config-renames",
    provider: "nextjs",
    category: "framework",
    target: "experimental.serverComponentsExternalPackages and bundlePagesExternals",
    kind: "renamed",
    summary:
      "Next.js 15 made two experimental options stable under new names: serverComponentsExternalPackages is now " +
      "serverExternalPackages and bundlePagesExternals is now bundlePagesRouterDependencies.",
    migration: "Move them out of `experimental` in next.config under their new names.",
    sourceUrl: `${NEXT_15}#serverexternalpackages`,
    appliesTo: { package: "next", range: ">=15.0.0-0" },
    matchers: [{ type: "file", path: NEXT_CONFIG, regex: /\b(serverComponentsExternalPackages|bundlePagesExternals)\b/ }],
    verified: true,
  },
  {
    id: "next-16-upgrade",
    provider: "nextjs",
    category: "framework",
    target: "Next.js 15",
    kind: "new_version",
    summary:
      "Next.js 16 needs Node.js 20.9, uses Turbopack for `next build` (custom webpack config fails the build), removes " +
      "synchronous request APIs, `next lint`, AMP, runtime config and the experimental PPR flags, and renames " +
      "middleware to proxy.",
    migration:
      "Run the upgrade codemod, then fix what it reports. Keep `next build --webpack` until a custom webpack config " +
      "has a Turbopack equivalent.",
    sourceUrl: NEXT_16,
    appliesTo: { package: "next", range: ">=15.0.0-0 <16.0.0" },
    upgrade: { package: "next", to: "^16.0.0" },
    codemods: [CODEMODS.nextUpgrade],
    matchers: [dep("next", ">=15.0.0-0 <16.0.0")],
    verified: true,
  },
  {
    id: "next-16-next-lint-removed",
    provider: "nextjs",
    category: "framework",
    target: "the next lint command and the eslint option in next.config",
    kind: "removed",
    summary: "Next.js 16 removed the `next lint` command and the `eslint` option in next.config.",
    migration: "Run ESLint directly (`\"lint\": \"eslint .\"`) with a flat config. The `next-lint-to-eslint-cli` codemod moves the script and config.",
    sourceUrl: `${NEXT_16}#next-lint-command`,
    appliesTo: { package: "next", range: "*" },
    codemods: [nextCodemod("next-lint-to-eslint-cli", "Replaces next lint with the ESLint CLI and writes a flat config.")],
    matchers: [
      { type: "file", path: PACKAGE_JSON, regex: /"[^"]+"\s*:\s*"[^"]*\bnext lint\b/ },
      { type: "file", path: NEXT_CONFIG, regex: /^\s*eslint\s*:/ },
    ],
    verified: true,
  },
  {
    id: "next-16-ppr-and-dynamic-io-flags",
    provider: "nextjs",
    category: "framework",
    target: "experimental.ppr, experimental_ppr, experimental.dynamicIO and experimental.useCache",
    kind: "removed",
    summary:
      "Next.js 16 removed the experimental Partial Prerendering flag and the route-level `experimental_ppr` export, " +
      "and the experimental dynamicIO and useCache flags. Cache Components replaces them.",
    migration: "Set `cacheComponents: true` at the top level of next.config and delete the old flags and `experimental_ppr` exports.",
    sourceUrl: `${NEXT_16}#partial-prerendering-ppr`,
    appliesTo: { package: "next", range: "*" },
    codemods: [nextCodemod("remove-experimental-ppr", "Removes experimental_ppr route segment exports.")],
    matchers: [
      { type: "ast", pattern: "export const experimental_ppr = $V" },
      { type: "file", path: NEXT_CONFIG, regex: /^\s*(ppr|dynamicIO|useCache)\s*:/ },
    ],
    verified: true,
  },
  {
    id: "next-16-unstable-cache-prefix",
    provider: "nextjs",
    category: "framework",
    target: "unstable_cacheLife, unstable_cacheTag and unstable_rootParams",
    kind: "renamed",
    summary:
      "cacheLife and cacheTag are stable in Next.js 16, so the `unstable_` names are gone, and unstable_rootParams " +
      "was removed.",
    migration:
      "Import `cacheLife` and `cacheTag` from next/cache without the prefix (the `remove-unstable-prefix` codemod does " +
      "this). Read root params with the next/root-params API.",
    sourceUrl: `${NEXT_16}#cachelife-and-cachetag`,
    appliesTo: { package: "next", range: "*" },
    codemods: [nextCodemod("remove-unstable-prefix", "Drops the unstable_ prefix from stabilised Next.js APIs.")],
    matchers: [{ type: "ast", rule: { kind: "identifier", regex: "^unstable_(cacheLife|cacheTag|rootParams)$" } }],
    verified: true,
  },
  {
    id: "next-16-config-options",
    provider: "nextjs",
    category: "framework",
    target: "experimental.turbopack, skipMiddlewareUrlNormalize and the removed devIndicators options",
    kind: "renamed",
    summary:
      "Next.js 16 moved `experimental.turbopack` to a top-level `turbopack` option, renamed skipMiddlewareUrlNormalize " +
      "to skipProxyUrlNormalize, and removed the appIsrStatus, buildActivity and buildActivityPosition devIndicators " +
      "options.",
    migration: "Move turbopack out of experimental, rename skipMiddlewareUrlNormalize to skipProxyUrlNormalize, and delete the removed devIndicators keys.",
    sourceUrl: NEXT_16,
    appliesTo: { package: "next", range: "*" },
    matchers: [
      {
        type: "ast",
        rule: {
          kind: "pair",
          has: { field: "key", regex: "^turbopack$" },
          inside: { kind: "pair", has: { field: "key", regex: "^experimental$" }, stopBy: "end" },
        },
      },
      { type: "file", path: NEXT_CONFIG, regex: /\b(skipMiddlewareUrlNormalize|appIsrStatus|buildActivity|buildActivityPosition)\s*:/ },
    ],
    verified: true,
  },
];

export const reactMigrations: ChangeRecord[] = [
  {
    id: "react-19-default-props-function-components",
    provider: "react",
    category: "framework",
    target: "defaultProps on function components",
    kind: "removed",
    summary: "React 19 ignores defaultProps on function components. Class components still support them.",
    migration: "Use ES6 default parameters in the function's props destructuring, e.g. `function Heading({ text = 'Hello' })`.",
    sourceUrl: `${REACT_19}#removed-proptypes-and-defaultprops`,
    appliesTo: { package: "react", range: "*" },
    codemods: [CODEMODS.reactRecipe],
    matchers: [
      {
        type: "ast",
        rule: {
          pattern: "$C.defaultProps = $V",
          // Class components keep defaultProps; skip names declared as classes in the same file.
          not: {
            inside: { kind: "program", has: { kind: "class_declaration", has: { field: "name", pattern: "$C" }, stopBy: "end" }, stopBy: "end" },
          },
        },
      },
    ],
    verified: true,
  },
  {
    id: "react-19-legacy-context",
    provider: "react",
    category: "framework",
    target: "legacy context (contextTypes, childContextTypes, getChildContext)",
    kind: "removed",
    summary: "React 19 removed legacy context: contextTypes, childContextTypes and getChildContext.",
    migration: "Create the context with `React.createContext()`, render a Provider, and read it with `static contextType` or useContext.",
    sourceUrl: `${REACT_19}#removed-removing-legacy-context`,
    appliesTo: { package: "react", range: "*" },
    matchers: [
      // `static contextTypes = …` class fields; the field node's kind differs between the JS and TS grammars.
      { type: "ast", rule: { kind: "property_identifier", regex: "^(child)?[cC]ontextTypes$", inside: { kind: "class_body", stopBy: "end" } } },
      { type: "ast", rule: { kind: "method_definition", has: { field: "name", regex: "^getChildContext$" } } },
      { type: "ast", pattern: "$C.contextTypes = $V" },
      { type: "ast", pattern: "$C.childContextTypes = $V" },
    ],
    verified: true,
  },
  {
    id: "react-19-test-renderer-shallow",
    provider: "react",
    category: "framework",
    target: "react-test-renderer/shallow",
    kind: "removed",
    summary: "React 19 removed react-test-renderer/shallow, and deprecated react-test-renderer itself.",
    migration: "Install react-shallow-renderer and import ShallowRenderer from it, or move the tests to @testing-library/react.",
    sourceUrl: `${REACT_19}#removed-react-test-renderer-shallow`,
    appliesTo: { package: "react", range: "*" },
    matchers: [{ type: "string", regex: /^react-test-renderer\/shallow$/ }],
    verified: true,
  },
  {
    id: "react-19-use-form-state",
    provider: "react",
    category: "framework",
    target: "ReactDOM.useFormState",
    kind: "renamed",
    summary: "React 19 renamed ReactDOM.useFormState to React.useActionState and deprecated the old name.",
    migration: "Import `useActionState` from react instead of `useFormState` from react-dom. The replace-use-form-state codemod does this.",
    sourceUrl: "https://react.dev/blog/2024/12/05/react-19#new-hook-useactionstate",
    appliesTo: { package: "react", range: "*" },
    codemods: [CODEMODS.reactRecipe],
    matchers: [{ type: "ast", pattern: "useFormState($$$)" }],
    verified: true,
  },
  {
    id: "react-19-umd-builds-removed",
    provider: "react",
    category: "framework",
    target: "React UMD builds",
    kind: "removed",
    summary: "React 19 no longer ships UMD builds, so `<script>` tags loading react or react-dom from a umd/ path break.",
    migration: "Load React as an ES module from an ESM CDN such as esm.sh, or bundle it.",
    sourceUrl: `${REACT_19}#umd-builds-removed`,
    appliesTo: { package: "react", range: "*" },
    matchers: [{ type: "file", path: /\.html?$/, regex: /react(-dom)?(@[^/"']*)?\/umd\// }],
    verified: true,
  },
  {
    id: "react-19-use-ref-argument",
    provider: "react",
    category: "framework",
    target: "useRef() without an argument (TypeScript)",
    kind: "signature_changed",
    summary: "React 19's types require an argument for useRef, so `useRef()` and `useRef<T>()` fail to typecheck.",
    migration: "Pass the initial value: `useRef<T>(null)` or `useRef(undefined)`. types-react-codemod's preset-19 does this.",
    sourceUrl: `${REACT_19}#useref-requires-argument`,
    appliesTo: { package: "@types/react", range: "*" },
    codemods: [CODEMODS.reactTypes],
    matchers: [{ type: "ast", pattern: "useRef()" }, { type: "ast", pattern: "useRef<$T>()" }],
    verified: true,
  },
];

export const eslintMigrations: ChangeRecord[] = [
  {
    id: "eslint-flat-config-migration",
    provider: "eslint",
    category: "framework",
    subject: "eslint",
    target: "eslintrc config files, .eslintignore and eslintConfig in package.json",
    kind: "removed",
    summary:
      "ESLint 9 stopped looking for eslintrc files, .eslintignore and the package.json eslintConfig key, and ESLint 10 " +
      "removed the eslintrc format entirely. Repos that still have them lint with no config, or not at all.",
    migration:
      "Write an eslint.config.js flat config: import plugins and shareable configs as objects, move `env` to " +
      "`languageOptions.globals`, `parser` to `languageOptions.parser`, `overrides` to separate config objects, and " +
      "`.eslintignore` / `ignorePatterns` to an `ignores` entry. `npx @eslint/migrate-config .eslintrc.json` writes a " +
      "starting point. Then delete the old files and the ESLINT_USE_FLAT_CONFIG variable.",
    sourceUrl: ESLINT_FLAT,
    appliesTo: { package: "eslint", range: "*" },
    codemods: [CODEMODS.eslintConfig],
    matchers: [
      { type: "file", path: /(^|\/)\.eslintrc(\.(js|cjs|json|ya?ml))?$/ },
      { type: "file", path: /(^|\/)\.eslintignore$/ },
      { type: "file", path: PACKAGE_JSON, regex: /"eslintConfig"\s*:/ },
    ],
    verified: true,
  },
  {
    id: "eslint-9-removed-rule-context-methods",
    provider: "eslint",
    category: "framework",
    subject: "eslint",
    target: "context.getScope, getAncestors, getSourceCode and other removed rule context methods",
    kind: "removed",
    summary:
      "ESLint 9 moved getScope, getAncestors, markVariableAsUsed, getDeclaredVariables and the token methods from the " +
      "rule context to SourceCode, and ESLint 10 removed context.getSourceCode, getFilename, getCwd, " +
      "getPhysicalFilename, parserOptions and parserPath.",
    migration:
      "In custom rules, use `context.sourceCode` and call `sourceCode.getScope(node)`, `sourceCode.getAncestors(node)` " +
      "and so on, and read `context.filename`, `context.cwd`, `context.physicalFilename` and `context.languageOptions`.",
    sourceUrl: `${ESLINT_9}#removed-context-methods`,
    appliesTo: { package: "eslint", range: "*" },
    matchers: [
      {
        type: "ast",
        rule: {
          kind: "call_expression",
          has: {
            field: "function",
            regex: "^context\\.(getScope|getAncestors|markVariableAsUsed|getDeclaredVariables|getSource|getSourceLines|getAllComments|getComments|getSourceCode|getFilename|getCwd|getPhysicalFilename)$",
          },
        },
      },
      { type: "ast", rule: { kind: "member_expression", regex: "^context\\.(parserOptions|parserPath)$" } },
    ],
    verified: true,
  },
  {
    id: "eslint-10-eslint-env-comments",
    provider: "eslint",
    category: "framework",
    subject: "eslint",
    target: "/* eslint-env */ comments",
    kind: "removed",
    summary: "Flat config ignores `/* eslint-env */` comments, and ESLint 10 reports them as errors.",
    migration: "Declare the globals in the config's `languageOptions.globals` (or with a `/* global */` comment) and delete the eslint-env comments.",
    sourceUrl: `${ESLINT_10}#eslint-env-comments`,
    appliesTo: { package: "eslint", range: ">=9.0.0" },
    matchers: [{ type: "file", path: JS_SOURCE, regex: /\/\*\s*eslint-env\b/ }],
    verified: true,
  },
];

export const expressMigrations: ChangeRecord[] = [
  {
    id: "express-5-upgrade",
    provider: "express",
    category: "framework",
    target: "Express 4",
    kind: "new_version",
    summary:
      "Express 5 needs Node.js 18, changes route path syntax, rejects several Express 4 signatures, makes req.query " +
      "read-only and req.body undefined when nothing parsed it, and sends rejected promises to the error handler.",
    migration: "Upgrade express to ^5, run the Express 5 codemods, then fix route paths and anything the tests catch.",
    sourceUrl: EXPRESS_5,
    appliesTo: { package: "express", range: "<5.0.0" },
    upgrade: { package: "express", to: "^5.0.0" },
    codemods: [CODEMODS.expressRecipe],
    matchers: [dep("express", "<5.0.0")],
    verified: true,
  },
  {
    id: "express-5-response-signatures",
    provider: "express",
    category: "framework",
    target: "res.redirect('back'), res.redirect(url, status), res.jsonp(obj, status) and res.send(status)",
    kind: "signature_changed",
    summary:
      "Express 5 dropped the magic 'back' string in res.redirect and res.location, the (url, status) and (obj, status) " +
      "argument orders, and res.send with a status number.",
    migration:
      "Use `res.redirect(req.get('Referrer') || '/')`, `res.redirect(301, url)`, `res.status(201).jsonp(obj)` and " +
      "`res.sendStatus(200)`.",
    sourceUrl: `${EXPRESS_5}#resredirectback-and-reslocationback`,
    appliesTo: { package: "express", range: "<5.0.0" },
    codemods: [CODEMODS.expressRecipe],
    matchers: [
      {
        type: "ast",
        rule: {
          kind: "string",
          regex: `^["']back["']$`,
          inside: { kind: "call_expression", has: { field: "function", regex: "^res\\.(redirect|location)$" }, stopBy: "end" },
        },
      },
      { type: "ast", rule: { pattern: "res.redirect($U, $S)", has: { field: "arguments", has: { kind: "number", nthChild: 2 } } } },
      { type: "ast", rule: { pattern: "res.jsonp($O, $S)", has: { field: "arguments", has: { kind: "number", nthChild: 2 } } } },
      { type: "ast", rule: { pattern: "res.send($S)", has: { field: "arguments", has: { kind: "number" } } } },
    ],
    verified: true,
  },
  {
    id: "express-5-request-and-static-changes",
    provider: "express",
    category: "framework",
    target: "req.query writes, app.param(fn), express.static hidden/from options and express.static.mime",
    kind: "signature_changed",
    summary:
      "In Express 5 req.query is a read-only getter, app.param(fn) is gone, express.static and res.sendFile no longer " +
      "take `hidden` or `from`, express.static.mime was removed, and res.vary() needs a field.",
    migration:
      "Copy req.query into a variable before changing it, register params with `app.param(name, fn)`, use " +
      "`dotfiles: 'allow'` and `root` instead of `hidden` and `from`, require mime-types directly, and pass the header " +
      "to res.vary.",
    sourceUrl: `${EXPRESS_5}#reqquery`,
    appliesTo: { package: "express", range: "<5.0.0" },
    codemods: [CODEMODS.expressRecipe],
    matchers: [
      { type: "ast", pattern: "req.query.$P = $V" },
      { type: "ast", pattern: "req.query = $V" },
      { type: "ast", rule: { pattern: "$A.param($F)", has: { field: "arguments", has: { any: [{ kind: "arrow_function" }, { kind: "function_expression" }] } } } },
      {
        type: "ast",
        rule: {
          kind: "pair",
          has: { field: "key", regex: "^(hidden|from)$" },
          inside: { kind: "call_expression", has: { field: "function", regex: "^(express\\.static|res\\.sendFile)$" }, stopBy: "end" },
        },
      },
      { type: "ast", pattern: "express.static.mime" },
      { type: "ast", pattern: "res.vary()" },
    ],
    verified: true,
  },
];

export const tailwindMigrations: ChangeRecord[] = [
  {
    id: "tailwind-4-upgrade",
    provider: "tailwindcss",
    category: "framework",
    target: "Tailwind CSS v3",
    kind: "new_version",
    summary:
      "Tailwind CSS v4 replaces the @tailwind directives with `@import \"tailwindcss\"`, moves the PostCSS plugin to " +
      "@tailwindcss/postcss and the CLI to @tailwindcss/cli, stops detecting tailwind.config.js automatically, removes " +
      "the deprecated opacity and flex utilities, renames the shadow, blur, rounded, ring and outline-none scales, and " +
      "targets Safari 16.4, Chrome 111 and Firefox 128.",
    migration:
      "Run `npx @tailwindcss/upgrade` on a branch (Node.js 20+), then review the rendered pages: the renamed utilities " +
      "keep working under their old names with a different size, so the diff alone won't show every visual change.",
    sourceUrl: TAILWIND_4,
    appliesTo: { package: "tailwindcss", range: "<4.0.0" },
    upgrade: { package: "tailwindcss", to: "^4.0.0" },
    codemods: [CODEMODS.tailwindUpgrade],
    // Visual changes no test suite catches: an issue with the plan, not a PR.
    scope: "issue",
    plan: [
      "Check the browsers you support: v4 needs Safari 16.4, Chrome 111 and Firefox 128. Stay on v3.4 if you need older ones.",
      "On a branch, run `npx @tailwindcss/upgrade` with Node.js 20 or later. It updates dependencies, moves the config into CSS and rewrites template classes.",
      "Replace `@tailwind base; @tailwind components; @tailwind utilities;` with `@import \"tailwindcss\";` if the tool didn't, and add `@config` if you keep a JavaScript config.",
      "Swap the `tailwindcss` PostCSS plugin for `@tailwindcss/postcss` (and drop postcss-import and autoprefixer), or the CLI for `@tailwindcss/cli`.",
      "Check the renamed utilities by eye: shadow-sm → shadow-xs, shadow → shadow-sm, rounded → rounded-sm, blur → blur-sm, ring → ring-3, outline-none → outline-hidden. Bare `border` now uses currentColor.",
      "Replace removed utilities: bg-opacity-* and the other *-opacity-* with /50 modifiers, flex-shrink-* with shrink-*, flex-grow-* with grow-*, overflow-ellipsis with text-ellipsis.",
      "Move `@layer utilities` and `@layer components` rules to `@utility`, and add `@reference` to CSS modules and Vue or Svelte style blocks that use @apply.",
      "Click through the main pages in each supported browser before merging.",
    ],
    matchers: [
      dep("tailwindcss", "<4.0.0"),
      { type: "file", path: /\.(css|scss|sass|less|pcss)$/, regex: /^\s*@tailwind\s+(base|components|utilities|variants|screens)\b/ },
      { type: "file", path: /(^|\/)postcss\.config\.(js|cjs|mjs|ts)$/, regex: /^\s*['"]?tailwindcss['"]?\s*:|require\(['"]tailwindcss['"]\)/ },
    ],
    verified: true,
  },
  {
    id: "tailwind-4-removed-utilities",
    provider: "tailwindcss",
    category: "framework",
    target: "*-opacity-*, flex-shrink-*, flex-grow-*, overflow-ellipsis and decoration-slice/clone",
    kind: "removed",
    summary:
      "Tailwind CSS v4 removed utilities that were deprecated in v3: the *-opacity-* utilities, flex-shrink-*, " +
      "flex-grow-*, overflow-ellipsis and decoration-slice/clone. v4 ignores them, so the styles silently disappear.",
    migration:
      "Use opacity modifiers (`bg-black/50` instead of `bg-black bg-opacity-50`), `shrink-*`, `grow-*`, " +
      "`text-ellipsis` and `box-decoration-slice` / `box-decoration-clone`.",
    sourceUrl: `${TAILWIND_4}#removed-deprecated-utilities`,
    appliesTo: { package: "tailwindcss", range: ">=4.0.0" },
    matchers: [
      {
        type: "file",
        path: TEMPLATES,
        classes: true,
        // Bare flex-shrink and flex-grow are also CSS properties (`flex-shrink: 0;` in a stylesheet string), and a
        // class name is never followed by a colon.
        regex:
          /(?<![\w-])(bg|text|border|divide|ring|placeholder)-opacity-\d+(?![\w-])|(?<![\w-])flex-(shrink|grow)(-\d+)?(?![\w-])(?!\s*:)|(?<![\w-])overflow-ellipsis(?![\w-])|(?<![\w-])decoration-(slice|clone)(?![\w-])/,
      },
    ],
    verified: true,
  },
];

export const frameworkMigrations: ChangeRecord[] = [
  ...nextjsMigrations,
  ...reactMigrations,
  ...eslintMigrations,
  ...expressMigrations,
  ...tailwindMigrations,
];
