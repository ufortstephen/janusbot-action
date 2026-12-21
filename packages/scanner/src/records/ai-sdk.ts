import type { ChangeRecord, Matcher } from "../types.ts";
import { objectKey } from "./rules.ts";

const V5_MIGRATION = "https://ai-sdk.dev/docs/migration-guides/migration-guide-5-0";
const V6_MIGRATION = "https://ai-sdk.dev/docs/migration-guides/migration-guide-6-0";
const V7_MIGRATION = "https://ai-sdk.dev/docs/migration-guides/migration-guide-7-0";
const BEFORE_V5 = { package: "ai", range: "<5" };
const BEFORE_V6 = { package: "ai", range: "<6" };
const BEFORE_V7 = { package: "ai", range: "<7" };
const GENERATE_CALLS = ["generateText", "streamText", "generateObject", "streamObject"];

export const aiSdk: ChangeRecord[] = [
  {
    id: "ai-sdk-ui-subpath-imports-removed",
    provider: "vercel-ai-sdk",
    subject: "ai",
    target: "imports from ai/react, ai/svelte, ai/vue, ai/solid",
    kind: "removed",
    summary: "The UI hooks moved out of the `ai` package into framework packages. ai 4.0 removed ai/svelte, ai/vue and ai/solid, and ai 5.0 removed ai/react.",
    migration: "Import from @ai-sdk/react, @ai-sdk/svelte, @ai-sdk/vue or @ai-sdk/solid and add that package as a dependency.",
    sourceUrl: "https://ai-sdk.dev/docs/migration-guides/migration-guide-4-0",
    matchers: [{ type: "string", regex: /^ai\/(react|svelte|vue|solid)$/ }],
    verified: true,
  },
  {
    id: "ai-sdk-v5-max-tokens",
    provider: "vercel-ai-sdk",
    target: "maxTokens option",
    kind: "renamed",
    summary: "maxTokens was renamed to maxOutputTokens in AI SDK 5.",
    migration: "Rename `maxTokens` to `maxOutputTokens` in generateText/streamText/generateObject calls.",
    sourceUrl: V5_MIGRATION,
    appliesTo: BEFORE_V5,
    matchers: [objectKey("maxTokens", GENERATE_CALLS)],
    verified: true,
  },
  {
    id: "ai-sdk-v5-tool-parameters",
    provider: "vercel-ai-sdk",
    target: "tool({ parameters })",
    kind: "renamed",
    summary: "Tool definitions use inputSchema instead of parameters in AI SDK 5.",
    migration: "Rename `parameters` to `inputSchema` in every tool() definition.",
    sourceUrl: V5_MIGRATION,
    appliesTo: BEFORE_V5,
    matchers: [objectKey("parameters", ["tool"])],
    verified: true,
  },
  {
    id: "ai-sdk-v5-max-steps",
    provider: "vercel-ai-sdk",
    target: "maxSteps option",
    kind: "signature_changed",
    summary: "maxSteps was replaced by stopWhen in AI SDK 5.",
    migration:
      "Replace `maxSteps: n` with `stopWhen: stepCountIs(n)` (import stepCountIs from 'ai'). AI SDK 7 renames it isStepCount.",
    sourceUrl: V5_MIGRATION,
    appliesTo: BEFORE_V5,
    matchers: [objectKey("maxSteps", [...GENERATE_CALLS, "useChat"])],
    verified: true,
  },
  {
    id: "ai-sdk-v5-data-stream-response",
    provider: "vercel-ai-sdk",
    target: "result.toDataStreamResponse()",
    kind: "renamed",
    summary: "Data stream responses were replaced by UI message streams in AI SDK 5.",
    migration: "Use `result.toUIMessageStreamResponse()` and update the client to the v5 useChat transport.",
    sourceUrl: V5_MIGRATION,
    appliesTo: BEFORE_V5,
    matchers: [{ type: "ast", pattern: "$R.toDataStreamResponse($$$)" }],
    verified: true,
  },
  {
    id: "ai-sdk-v5-core-message",
    provider: "vercel-ai-sdk",
    target: "CoreMessage type",
    kind: "renamed",
    summary: "CoreMessage was renamed to ModelMessage in AI SDK 5.",
    migration: "Replace `CoreMessage` with `ModelMessage`.",
    sourceUrl: V5_MIGRATION,
    appliesTo: BEFORE_V5,
    matchers: [{ type: "ast", rule: { kind: "type_identifier", regex: "^CoreMessage$" } }],
    verified: true,
  },
  {
    id: "ai-sdk-v5-usechat-input-helpers",
    provider: "vercel-ai-sdk",
    target: "useChat input, handleInputChange, handleSubmit, append, reload, isLoading",
    kind: "removed",
    summary:
      "useChat no longer manages the input in AI SDK 5. input, handleInputChange, handleSubmit and isLoading " +
      "were removed, append became sendMessage and reload became regenerate.",
    migration:
      "Keep the input in your own state, call `sendMessage({ text })` on submit, use `regenerate()` " +
      "instead of `reload()`, and read `status` instead of `isLoading`.",
    sourceUrl: V5_MIGRATION,
    appliesTo: BEFORE_V5,
    matchers: [fromUseChat("input", "handleInputChange", "handleSubmit", "append", "reload", "isLoading")],
    verified: true,
  },
  {
    id: "ai-sdk-v5-stream-data",
    provider: "vercel-ai-sdk",
    target: "StreamData and createDataStreamResponse",
    kind: "removed",
    summary: "StreamData and createDataStreamResponse were replaced by UI message streams in AI SDK 5.",
    migration:
      "Build the response with `createUIMessageStream` and `createUIMessageStreamResponse`, writing custom " +
      "data parts with `writer.write(...)`.",
    sourceUrl: V5_MIGRATION,
    appliesTo: BEFORE_V5,
    matchers: [
      { type: "ast", pattern: "new StreamData($$$)" },
      { type: "ast", pattern: "createDataStreamResponse($$$)" },
    ],
    verified: true,
  },
  {
    id: "ai-sdk-v5-provider-metadata-input",
    provider: "vercel-ai-sdk",
    target: "providerMetadata call option",
    kind: "renamed",
    summary: "The providerMetadata call option was renamed to providerOptions in AI SDK 5. Results still use providerMetadata.",
    migration: "Rename `providerMetadata` to `providerOptions` in generateText/streamText calls.",
    sourceUrl: V5_MIGRATION,
    appliesTo: BEFORE_V5,
    matchers: [objectKey("providerMetadata", GENERATE_CALLS)],
    verified: true,
  },
  {
    id: "ai-sdk-v6-convert-to-core-messages",
    provider: "vercel-ai-sdk",
    target: "convertToCoreMessages",
    kind: "removed",
    summary: "convertToCoreMessages was removed in AI SDK 6. Its replacement, convertToModelMessages, is now async.",
    migration: "Replace `convertToCoreMessages(messages)` with `await convertToModelMessages(messages)`.",
    sourceUrl: V6_MIGRATION,
    appliesTo: BEFORE_V6,
    matchers: [{ type: "ast", pattern: "convertToCoreMessages($$$)" }],
    verified: true,
  },
  {
    id: "ai-sdk-v6-experimental-agent",
    provider: "vercel-ai-sdk",
    target: "Experimental_Agent class",
    kind: "removed",
    summary: "Experimental_Agent was replaced by ToolLoopAgent in AI SDK 6, and its system option became instructions.",
    migration:
      "Use `new ToolLoopAgent({ instructions, ... })`. The default stop condition is now 20 steps instead of 1, " +
      "so set stopWhen if you relied on the old default.",
    sourceUrl: V6_MIGRATION,
    appliesTo: BEFORE_V6,
    matchers: [{ type: "ast", pattern: "new Experimental_Agent($$$)" }],
    verified: true,
  },
  {
    id: "ai-sdk-v6-text-embedding-model",
    provider: "vercel-ai-sdk",
    target: "provider.textEmbeddingModel() and provider.textEmbedding()",
    kind: "renamed",
    summary: "The provider embedding methods were renamed in AI SDK 6.",
    migration: "Use `provider.embeddingModel(...)` instead of `textEmbeddingModel`, and `provider.embedding(...)` instead of `textEmbedding`.",
    sourceUrl: V6_MIGRATION,
    appliesTo: BEFORE_V6,
    matchers: [
      { type: "ast", pattern: "$P.textEmbeddingModel($$$)" },
      { type: "ast", pattern: "$P.textEmbedding($$$)" },
    ],
    verified: true,
  },
  {
    id: "ai-sdk-generate-object-deprecated",
    provider: "vercel-ai-sdk",
    target: "generateObject and streamObject",
    kind: "deprecated",
    summary: "generateObject and streamObject are deprecated since AI SDK 6 in favour of structured output on generateText and streamText.",
    migration:
      "Call `generateText({ ..., output: Output.object({ schema }) })` and read `result.output`, or " +
      "`streamText` with the same option and read `partialOutputStream`.",
    sourceUrl: V6_MIGRATION,
    appliesTo: { package: "ai", range: ">=6" },
    matchers: [
      { type: "ast", pattern: "generateObject($$$)" },
      { type: "ast", pattern: "streamObject($$$)" },
    ],
    verified: true,
  },
  {
    id: "ai-sdk-v7-step-count-is",
    provider: "vercel-ai-sdk",
    target: "stepCountIs()",
    kind: "renamed",
    summary: "stepCountIs was renamed to isStepCount in AI SDK 7. The old name is still exported as an alias, so code keeps working.",
    migration: "Replace `stepCountIs(n)` with `isStepCount(n)` and update the import from 'ai'.",
    sourceUrl: V7_MIGRATION,
    appliesTo: BEFORE_V7,
    matchers: [{ type: "ast", pattern: "stepCountIs($$$)" }],
    verified: true,
  },
  {
    id: "ai-sdk-v7-experimental-options",
    provider: "vercel-ai-sdk",
    target: "experimental_output, experimental_prepareStep, experimental_activeTools, experimental_generateImage",
    kind: "renamed",
    summary: "AI SDK 7 dropped the experimental_ prefix from these APIs, and the old names no longer work.",
    migration:
      "Use `output` (and `result.output`), `prepareStep`, `activeTools`, `generateImage` and `customProvider`.",
    sourceUrl: V7_MIGRATION,
    appliesTo: BEFORE_V7,
    matchers: [
      ...["experimental_output", "experimental_prepareStep", "experimental_activeTools"].map((k) => objectKey(k, GENERATE_CALLS)),
      { type: "ast", pattern: "$R.experimental_output" },
      { type: "ast", pattern: "experimental_generateImage($$$)" },
      { type: "ast", pattern: "experimental_customProvider($$$)" },
    ],
    verified: true,
  },
  {
    id: "ai-sdk-v7-google-provider-names",
    provider: "vercel-ai-sdk",
    target: "createGoogleGenerativeAI from @ai-sdk/google",
    kind: "renamed",
    summary: "The Google provider's GoogleGenerativeAI-named exports were renamed in AI SDK 7.",
    migration: "Use the Google-named exports, for example `createGoogle(...)` instead of `createGoogleGenerativeAI(...)`.",
    sourceUrl: V7_MIGRATION,
    appliesTo: BEFORE_V7,
    matchers: [{ type: "ast", pattern: "createGoogleGenerativeAI($$$)" }],
    verified: true,
  },
  {
    id: "ai-sdk-v7-system-option",
    provider: "vercel-ai-sdk",
    target: "system option",
    kind: "deprecated",
    summary: "The top-level system option is deprecated in AI SDK 7, and system messages inside messages are rejected by default.",
    migration: "Rename `system` to `instructions` in generateText/streamText calls, and move system messages out of `messages`.",
    sourceUrl: V7_MIGRATION,
    appliesTo: { package: "ai", range: ">=7" },
    matchers: [objectKey("system", GENERATE_CALLS)],
    verified: true,
  },
];

/** Matches names destructured from a useChat() call, e.g. `const { input, append } = useChat()`. */
function fromUseChat(...names: string[]): Matcher {
  return {
    type: "ast",
    rule: {
      kind: "shorthand_property_identifier_pattern",
      regex: `^(${names.join("|")})$`,
      inside: { kind: "variable_declarator", has: { field: "value", pattern: "useChat($$$)" }, stopBy: "end" },
    },
  };
}
