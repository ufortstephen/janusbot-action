import type { ChangeRecord, Matcher } from "../types.ts";
import { callKey } from "./rules.ts";

/*
 * SDK major upgrades. One record per SDK covers every breaking change between the oldest major it applies to and
 * the latest, so a repo gets one PR that bumps the dependency and rewrites the call sites, rather than one per
 * major that would conflict. Each was checked against the SDK's own changelog or migration guide on 2026-11-10.
 */

const dep = (name: string, range: string, ecosystem: "npm" | "pypi" = "npm"): Matcher => ({ type: "dependency", package: name, range, ecosystem });
/** Lines in Python files; Python isn't parsed, so these are regexes over source lines. */
const py = (regex: RegExp): Matcher => ({ type: "file", path: /\.py$/, regex });
/** A call whose callee text matches `regex`, e.g. `\.projects\.createCard$`. */
const call = (regex: string): Matcher => ({ type: "ast", rule: { kind: "call_expression", has: { field: "function", regex } } });
/** A property named `key` in the options object of `new <ctor>(...)`. */
const ctorKey = (key: string, ctor: string): Matcher => ({
  type: "ast",
  rule: {
    any: [{ kind: "pair", has: { field: "key", regex: `^(${key})$` } }, { kind: "shorthand_property_identifier", regex: `^(${key})$` }],
    inside: { kind: "new_expression", has: { field: "constructor", regex: `^${ctor}$` }, stopBy: "end" },
  },
});

export const sdkMajors: ChangeRecord[] = [
  {
    id: "openai-node-v7-upgrade",
    provider: "openai",
    category: "sdk_major",
    target: "openai npm package v4 to v6",
    kind: "signature_changed",
    summary:
      "openai-node 7 is current. v5 removed the beta.chat namespace, runFunctions, the httpAgent option, fileFromPath " +
      "and openai/src imports, renamed the runTools events, and made all but the last path parameter named. v6 widened " +
      "function-call output items to string or content arrays. v7 requires Node.js 22.",
    migration:
      "Upgrade openai to ^7. Move `client.beta.chat.completions.parse/stream/runTools` to `client.chat.completions.*`, " +
      "replace `runFunctions` with `runTools` and listen for `functionToolCall` / `functionToolCallResult` / " +
      "`finalFunctionToolCall` events, pass a proxy through `fetchOptions` instead of `httpAgent`, use " +
      "`fs.createReadStream` instead of `fileFromPath`, import from `openai/*` instead of `openai/src/*`, and pass " +
      "parent ids by name, e.g. `vectorStores.files.retrieve('file_1', { vector_store_id: 'vs_1' })`. Raise Node.js " +
      "to 22 in engines, CI and Docker images. The v4 to v5 steps are in MIGRATION.md; v6 and v7 are in CHANGELOG.md.",
    sourceUrl: "https://github.com/openai/openai-node/blob/master/MIGRATION.md",
    appliesTo: { package: "openai", range: ">=4 <7" },
    upgrade: { package: "openai", to: "^7.0.0" },
    matchers: [
      dep("openai", ">=4 <7"),
      { type: "ast", pattern: "$C.beta.chat.completions.$M($$$)" },
      { type: "ast", pattern: "$C.chat.completions.runFunctions($$$)" },
      { type: "ast", pattern: "$X.fileFromPath($$$)" },
      { type: "ast", pattern: "$R.finalFunctionCall()" },
      { type: "string", regex: /^openai\/src(\/|$)/ },
      ctorKey("httpAgent", "OpenAI"),
      {
        type: "ast",
        rule: {
          kind: "string",
          regex: `^["'](functionCall|functionCallResult|finalFunctionCall|finalFunctionCallResult)["']$`,
          inside: { kind: "call_expression", has: { field: "function", regex: "\\.on$" }, stopBy: "end" },
        },
      },
    ],
    verified: true,
  },
  {
    id: "anthropic-sdk-ts-v1-upgrade",
    provider: "anthropic",
    category: "sdk_major",
    target: "@anthropic-ai/sdk 0.x",
    kind: "signature_changed",
    summary:
      "@anthropic-ai/sdk 1.0 (2026-10-21) targets API version 2026-10-21. It removed Text Completions, " +
      "temperature/top_p/top_k, `betas` on the non-beta Models methods and the tool runner's compactionControl. It " +
      "sends the API key as `Authorization: Bearer`, allows one credential per client, and MessageParam is now a union.",
    migration:
      "Upgrade @anthropic-ai/sdk to ^1, and any platform packages (bedrock, vertex, foundry) to their v1 in the same " +
      "change. Move `client.completions.create` calls to `client.messages.create`, drop sampling parameters, call " +
      "`client.beta.models.list({ betas })` for beta model listings, replace `compactionControl` with server-side " +
      "`context_management` compaction, pass only one of apiKey / authToken / credentials, send per-request keys as " +
      "`Authorization: Bearer`, and turn `interface X extends MessageParam` into an intersection type.",
    sourceUrl: "https://platform.claude.com/docs/en/api/migration-2026-10-21#typescript",
    appliesTo: { package: "@anthropic-ai/sdk", range: "<1.0.0" },
    upgrade: { package: "@anthropic-ai/sdk", to: "^1.0.0" },
    matchers: [
      dep("@anthropic-ai/sdk", "<1.0.0"),
      callKey("max_tokens_to_sample", String.raw`\.completions\.create$`),
      { type: "ast", rule: { kind: "pair", has: { field: "key", regex: "^compactionControl$" } } },
      { type: "string", regex: /^@anthropic-ai\/sdk\/lib\/tools\/CompactionControl/ },
      { type: "string", regex: /^x-api-key$/i },
      {
        type: "ast",
        rule: {
          kind: "pair",
          has: { field: "key", regex: "^betas$" },
          inside: {
            kind: "call_expression",
            has: { field: "function", regex: String.raw`\.models\.(list|retrieve)$` },
            not: { has: { field: "function", regex: String.raw`\.beta\.models\.` } },
            stopBy: "end",
          },
        },
      },
      {
        type: "ast",
        rule: {
          kind: "object",
          all: [
            { has: { any: [{ kind: "pair", has: { field: "key", regex: "^apiKey$" } }, { kind: "shorthand_property_identifier", regex: "^apiKey$" }] } },
            {
              has: {
                any: [
                  { kind: "pair", has: { field: "key", regex: "^(authToken|credentials)$" } },
                  { kind: "shorthand_property_identifier", regex: "^(authToken|credentials)$" },
                ],
              },
            },
          ],
          inside: { kind: "new_expression", has: { field: "constructor", regex: "^Anthropic$" }, stopBy: "end" },
        },
      },
      { type: "file", path: /\.(ts|tsx|mts|cts)$/, regex: /\binterface\s+\w+\s+extends\s+[^{]*\b(Anthropic\.)?(Beta)?MessageParam\b/ },
    ],
    verified: true,
  },
  {
    id: "stripe-node-v23-upgrade",
    provider: "stripe",
    category: "sdk_major",
    target: "stripe npm package v22 and earlier",
    kind: "signature_changed",
    summary:
      "stripe-node 23 pins API version 2026-09-30.endive and needs Node.js 20. It removed Stripe.ErrorType, the " +
      "top-level stripe.constructEventWithoutVerification, and payment_method_types on Checkout Sessions, " +
      "PaymentIntents and SetupIntents; verifyHeader now checks timestamp tolerance by default. v22 made Stripe a " +
      "class that must be called with `new` and removed callbacks.",
    migration:
      "Upgrade stripe to ^23. Replace `Stripe.ErrorType` with `Stripe.errors` in type annotations, call " +
      "`stripe.webhooks.constructEventWithoutVerification`, use `allowed_payment_method_types` on Checkout Sessions " +
      "(read the endive changelog for PaymentIntents and SetupIntents), pass `0` as verifyHeader's fourth argument " +
      "only where skipping the tolerance check is intended, write `new Stripe(key)` instead of `Stripe(key)` or " +
      "`require('stripe')(key)`, and await API calls instead of passing callbacks. The migration guides for v22 and v23 " +
      "are linked from the changelog.",
    sourceUrl: "https://github.com/stripe/stripe-node/blob/master/CHANGELOG.md#23-0-0",
    appliesTo: { package: "stripe", range: "<23.0.0" },
    upgrade: { package: "stripe", to: "^23.0.0" },
    matchers: [
      dep("stripe", "<23.0.0"),
      { type: "file", path: /\.(m|c)?(j|t)sx?$/, regex: /\bStripe\.ErrorType\b/ },
      {
        type: "ast",
        rule: {
          pattern: "$S.constructEventWithoutVerification($$$)",
          not: { has: { field: "function", regex: String.raw`\.webhooks\.constructEventWithoutVerification$` } },
        },
      },
      { type: "ast", pattern: "$S.webhooks.signature.verifyHeader($P, $H, $K)" },
      { type: "ast", pattern: "Stripe($$$)" },
      {
        type: "ast",
        rule: {
          kind: "call_expression",
          has: { field: "function", kind: "call_expression", pattern: "require($M)", has: { kind: "string", regex: `^["']stripe["']$`, stopBy: "end" } },
        },
      },
      callKey("payment_method_types", String.raw`\.(checkout\.sessions\.create|paymentIntents\.(create|update|confirm)|setupIntents\.(create|update))$`),
    ],
    verified: true,
  },
  {
    id: "google-genai-v3-upgrade",
    provider: "google",
    category: "sdk_major",
    subject: "@google/genai",
    target: "@google/genai v1 and v2",
    kind: "signature_changed",
    summary:
      "@google/genai 3.0 (2026-11-06) defaults Gemini Developer API clients to API version v1 instead of v1beta and " +
      "needs Node.js 22. 2.0 changed only the Interactions API: `outputs` became `steps`, the streaming events were " +
      "renamed and `response_mime_type` was removed.",
    migration:
      "Upgrade @google/genai to ^3. Clients that rely on v1beta-only features should pass `apiVersion: 'v1beta'`. For " +
      "Interactions, read `interaction.steps` (or `output_text`) instead of `outputs`, listen for `interaction.created`, " +
      "`step.start|delta|stop` and `interaction.completed`, and use the polymorphic `response_format`. Raise Node.js " +
      "to 22.",
    sourceUrl: "https://github.com/googleapis/js-genai/blob/main/CHANGELOG.md",
    appliesTo: { package: "@google/genai", range: "<3.0.0" },
    upgrade: { package: "@google/genai", to: "^3.0.0" },
    matchers: [
      dep("@google/genai", "<3.0.0"),
      { type: "string", regex: /^(interaction\.start|interaction\.complete|content\.(start|delta|stop))$/ },
      callKey("response_mime_type", String.raw`\.interactions\.create$`),
    ],
    verified: true,
  },
  {
    id: "twilio-node-v6-upgrade",
    provider: "twilio",
    category: "sdk_major",
    subject: "twilio",
    target: "twilio npm package v5 and earlier",
    kind: "new_version",
    summary:
      "twilio-node 6 raised the minimum Node.js version to 20 with no API changes. Code still on v3 also has the v4 " +
      "renames: the TwiML SSML helpers lost their `ssml` prefix and Refer.referSip became Refer.sip.",
    migration:
      "Upgrade twilio to ^6 and run on Node.js 20 or later. Rename `say.ssmlEmphasis()` to `say.emphasis()` (and " +
      "ssmlBreak → break_, ssmlLang → lang, ssmlP → p, ssmlPhoneme → phoneme, ssmlProsody → prosody, ssmlS → s, " +
      "ssmlSayAs → sayAs, ssmlSub → sub, ssmlW → w) and `referSip()` to `sip()`.",
    sourceUrl: "https://github.com/twilio/twilio-node/blob/main/UPGRADE.md",
    appliesTo: { package: "twilio", range: "<6.0.0" },
    upgrade: { package: "twilio", to: "^6.0.0" },
    matchers: [dep("twilio", "<6.0.0"), call(String.raw`\.(ssml(Break|Emphasis|Lang|P|Phoneme|Prosody|S|SayAs|Sub|W)|referSip)$`)],
    verified: true,
  },
  {
    id: "sendgrid-mail-v8-upgrade",
    provider: "sendgrid",
    category: "sdk_major",
    subject: "@sendgrid/mail",
    target: "@sendgrid/mail v7 and earlier",
    kind: "new_version",
    summary:
      "@sendgrid/mail 8 dropped Node.js versions below 12 and moved to a patched axios for a security fix. The mail " +
      "API itself didn't change.",
    migration: "Upgrade @sendgrid/mail (and any other @sendgrid packages) to ^8. No call sites change.",
    sourceUrl: "https://github.com/sendgrid/sendgrid-nodejs/blob/main/UPGRADE.md",
    appliesTo: { package: "@sendgrid/mail", range: "<8.0.0" },
    upgrade: { package: "@sendgrid/mail", to: "^8.0.0" },
    matchers: [dep("@sendgrid/mail", "<8.0.0")],
    verified: true,
  },
  {
    id: "slack-web-api-v8-upgrade",
    provider: "slack",
    category: "sdk_major",
    subject: "@slack/web-api",
    target: "@slack/web-api v7 and earlier",
    kind: "signature_changed",
    summary:
      "@slack/web-api 8 replaced axios with fetch, removing the agent, tls, requestInterceptor, adapter and " +
      "attachOriginalToWebAPIRequestError options; replaced `error.code === ErrorCode.*` checks with error classes; " +
      "removed files.upload, rtm.start and the workflows step methods; and needs Node.js 20.",
    migration:
      "Upgrade @slack/web-api to ^8. Check errors with `error instanceof WebAPIPlatformError` (and the other " +
      "WebAPI*Error classes), pass a custom `fetch` instead of an agent or interceptor, call `filesUploadV2` instead " +
      "of `files.upload` and `rtm.connect` instead of `rtm.start`, and remove the retired Steps from Apps calls.",
    sourceUrl: "https://github.com/slackapi/node-slack-sdk/blob/main/packages/web-api/CHANGELOG.md",
    appliesTo: { package: "@slack/web-api", range: "<8.0.0" },
    upgrade: { package: "@slack/web-api", to: "^8.0.0" },
    matchers: [
      dep("@slack/web-api", "<8.0.0"),
      { type: "ast", rule: { kind: "member_expression", regex: "^ErrorCode\\.(PlatformError|RequestError|HTTPError|RateLimitedError)$" } },
      call(String.raw`\.(files\.upload|rtm\.start|workflows\.(stepCompleted|stepFailed|updateStep))$`),
      ctorKey("agent|tls|requestInterceptor|adapter|attachOriginalToWebAPIRequestError", "WebClient"),
    ],
    verified: true,
  },
  {
    id: "octokit-rest-v22-upgrade",
    provider: "github",
    category: "sdk_major",
    subject: "@octokit/rest",
    target: "@octokit/rest v21 and earlier",
    kind: "removed",
    summary:
      "@octokit/rest 22 removed the deprecated classic Projects endpoints and the Copilot usage metrics endpoints, " +
      "and dropped Node.js 18. v21 made the package ESM-only.",
    migration:
      "Upgrade @octokit/rest to ^22. Replace `octokit.rest.projects.*` calls with the Projects (v2) GraphQL API and " +
      "the Copilot usage metrics calls with the current Copilot metrics endpoints, then switch `require('@octokit/rest')` " +
      "to `import` (or rely on require(esm) in Node.js 22+).",
    sourceUrl: "https://github.com/octokit/rest.js/releases/tag/v22.0.0",
    appliesTo: { package: "@octokit/rest", range: "<22.0.0" },
    upgrade: { package: "@octokit/rest", to: "^22.0.0" },
    matchers: [
      dep("@octokit/rest", "<22.0.0"),
      call(
        String.raw`\.projects\.(addCollaborator|createCard|createColumn|createForAuthenticatedUser|createForOrg|createForRepo|delete|deleteCard|deleteColumn|get|getCard|getColumn|getPermissionForUser|listCards|listCollaborators|listColumns|listForOrg|listForRepo|listForUser|moveCard|moveColumn|removeCollaborator|update|updateCard|updateColumn)$`,
      ),
      call(String.raw`\.copilot\.usageMetricsFor(Org|Team)$`),
    ],
    verified: true,
  },
  {
    id: "pypi-openai-v3-upgrade",
    provider: "openai",
    category: "sdk_major",
    target: "openai Python SDK 1.x and 2.x",
    kind: "signature_changed",
    summary:
      "openai-python 3.0 (2026-08-12) uses HTTPX2 instead of httpx and no longer installs httpx or certifi, so custom " +
      "`http_client=httpx.Client(...)` setups and httpx transports break. 2.0 widened function-call output items to " +
      "string or content arrays. 2.49 requires Python 3.10.",
    migration:
      "Upgrade openai to >=3,<4. Pass `DefaultHttpx2Client(...)` or an `httpx2.Client` as http_client, rename " +
      "`httpx.Timeout`, `Limits`, `HTTPTransport` and friends to their `httpx2` equivalents, swap HttpxAiohttpClient " +
      "for `openai[aiohttp]` and `DefaultAioHttpClient()`, and handle `.output` on tool-call output items as either a " +
      "string or a list. Run on Python 3.10 or later.",
    sourceUrl: "https://github.com/openai/openai-python/blob/main/httpx2.md",
    ecosystem: "pypi",
    appliesTo: { package: "openai", range: ">=1.0.0 <3.0.0" },
    upgrade: { package: "openai", to: ">=3,<4", ecosystem: "pypi" },
    matchers: [
      dep("openai", ">=1.0.0 <3.0.0", "pypi"),
      // Only on an OpenAI client's line, so an Anthropic client with its own httpx setup isn't flagged here.
      py(/\b(Async)?(Azure)?OpenAI\(.*http_client\s*=\s*(cast\([^,]*,\s*)?httpx\.(Async)?Client\(/),
      py(/\bHttpxAiohttpClient\(/),
    ],
    verified: true,
  },
  {
    id: "pypi-anthropic-v2-upgrade",
    provider: "anthropic",
    category: "sdk_major",
    target: "anthropic Python SDK 0.x and 1.x",
    kind: "signature_changed",
    summary:
      "anthropic-python 1.0 (2026-08-20) moved to httpx2 and removed Text Completions, temperature/top_p/top_k on the " +
      "messages methods, anthropic.Transport, compaction_control and the region fallback for AnthropicBedrock. 2.0 " +
      "(2026-10-21) targets API version 2026-10-21: MessageParam is a union that can't be called, `betas` moved to " +
      "client.beta.models, and a client takes one credential.",
    migration:
      "Upgrade anthropic to >=2,<3. Pass an httpx2 client as http_client, move `client.completions.create` to " +
      "`client.messages.create`, drop sampling parameters (or send them through extra_body for older models), use " +
      "server-side context_management instead of compaction_control, pass aws_region to AnthropicBedrock, write " +
      "MessageParam values as dicts, call `client.beta.models.list(betas=...)`, and give the client one of api_key " +
      "or auth_token. Run on Python 3.10 or later. MIGRATION.md has every step.",
    sourceUrl: "https://github.com/anthropics/anthropic-sdk-python/blob/main/MIGRATION.md",
    ecosystem: "pypi",
    appliesTo: { package: "anthropic", range: "<2.0.0" },
    upgrade: { package: "anthropic", to: ">=2,<3", ecosystem: "pypi" },
    matchers: [
      dep("anthropic", "<2.0.0", "pypi"),
      py(/\b(HUMAN_PROMPT|AI_PROMPT)\b|max_tokens_to_sample\s*=/),
      py(/\b(Async)?Anthropic\w*\(.*http_client\s*=\s*httpx\.(Async)?Client\(|anthropic\.(Transport|ProxiesTypes)\b/),
      py(/compaction_control\s*=/),
      py(/\b(Beta)?MessageParam\(/),
      py(/\b(Async)?AnthropicBedrock\(\s*\)/),
      py(/messages\.(create|stream|parse)\(.*\b(temperature|top_p|top_k)\s*=/),
    ],
    verified: true,
  },
  {
    id: "pypi-stripe-v16-upgrade",
    provider: "stripe",
    category: "sdk_major",
    target: "stripe Python SDK 15 and earlier",
    kind: "signature_changed",
    summary:
      "stripe-python 16 (API version 2026-09-30.endive) removed StripeObject.request(), renamed stripe.Reversal to " +
      "stripe.TransferReversal, and requires path parameters to be positional. 15 dropped Python 3.7 and 3.8 and " +
      "StripeObject no longer inherits from dict.",
    migration:
      "Upgrade stripe to >=16,<17. Use `StripeClient.raw_request()` for custom requests, `stripe.TransferReversal` " +
      "instead of `stripe.Reversal`, pass ids positionally (`client.v1.customers.retrieve(\"cus_123\")`), and stop " +
      "treating Stripe objects as dicts.",
    sourceUrl: "https://github.com/stripe/stripe-python/wiki/Migration-guide-for-v16",
    ecosystem: "pypi",
    appliesTo: { package: "stripe", range: "<16.0.0" },
    upgrade: { package: "stripe", to: ">=16,<17", ecosystem: "pypi" },
    matchers: [
      dep("stripe", "<16.0.0", "pypi"),
      py(/\bstripe\.Reversal\b/),
      py(/client\.v[12]\.[\w.]+\.(retrieve|update|delete|cancel)\(\s*\w+\s*=\s*["']|stripe\.\w+\.retrieve_\w+\(\s*\w+\s*=/),
    ],
    verified: true,
  },
];
