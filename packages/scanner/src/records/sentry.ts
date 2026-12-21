import type { ChangeRecord, Matcher } from "../types.ts";

const V8 = "https://docs.sentry.io/platforms/javascript/migration/v7-to-v8/";
const V8_DETAILED = "https://github.com/getsentry/sentry-javascript/blob/develop/docs/migration/v7-to-v8.md";

const REMOVED_PACKAGES = ["@sentry/hub", "@sentry/tracing", "@sentry/integrations"];

export const sentry: ChangeRecord[] = [
  {
    id: "sentry-v8-removed-packages",
    provider: "sentry",
    target: REMOVED_PACKAGES.join(", "),
    kind: "deprecated",
    summary:
      "Sentry's JavaScript SDK 8 removed @sentry/hub, @sentry/tracing and @sentry/integrations. " +
      "They're no longer published, so they stay on 7.x and don't work with the v8 SDKs.",
    migration:
      "Remove them and import from the SDK itself: `Sentry.browserTracingIntegration()` instead of BrowserTracing, " +
      "`Sentry.replayIntegration()` instead of Replay, and function integrations such as `rewriteFramesIntegration()`. " +
      "Node SDKs need no tracing import at all. `npx @sentry/migr8` automates much of it.",
    sourceUrl: V8,
    matchers: REMOVED_PACKAGES.flatMap((name): Matcher[] => [
      { type: "dependency", package: name, range: "*" },
      { type: "string", regex: new RegExp(`^${name.replace("/", "\\/")}(\\/.*)?$`) },
    ]),
    verified: true,
  },
  {
    id: "sentry-v8-express-handlers-removed",
    provider: "sentry",
    target: "Sentry.Handlers.requestHandler, tracingHandler, errorHandler and trpcMiddleware",
    kind: "removed",
    summary: "@sentry/node 8 removed Sentry.Handlers. Express and Connect apps instrument themselves once Sentry is initialised.",
    migration:
      "Initialise Sentry before anything else is required, drop the request and tracing handlers, and call " +
      "`Sentry.setupExpressErrorHandler(app)` after the routes. `Sentry.Handlers.trpcMiddleware()` becomes `Sentry.trpcMiddleware()`.",
    sourceUrl: V8_DETAILED,
    // On 7 these still work; they break once the repo is on 8.
    appliesTo: { package: "@sentry/node", range: ">=8.0.0" },
    matchers: [
      {
        type: "ast",
        rule: { kind: "member_expression", regex: "(^|\\.)Handlers\\.(requestHandler|tracingHandler|errorHandler|trpcMiddleware)$" },
      },
    ],
    verified: true,
  },
  {
    id: "sentry-v8-class-integrations-removed",
    provider: "sentry",
    target: "class-based integrations (new BrowserTracing(), new Sentry.Replay(), new Sentry.Integrations.X())",
    kind: "removed",
    summary: "Sentry's JavaScript SDK 8 removed class-based integrations. Integrations are now functions.",
    migration:
      "Call the function form: `Sentry.browserTracingIntegration()`, `Sentry.replayIntegration()`, and for example " +
      "`new Integrations.LinkedErrors()` becomes `Sentry.linkedErrorsIntegration()`.",
    sourceUrl: V8,
    matchers: [
      { type: "ast", pattern: "new BrowserTracing($$$)" },
      { type: "ast", pattern: "new Sentry.BrowserTracing($$$)" },
      { type: "ast", pattern: "new Sentry.Replay($$$)" },
      { type: "ast", pattern: "new Sentry.Integrations.$I($$$)" },
    ],
    verified: true,
  },
];
