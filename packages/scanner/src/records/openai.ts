import type { ChangeRecord } from "../types.ts";
import { modelIds } from "./rules.ts";

const DEPRECATIONS = "https://developers.openai.com/api/docs/deprecations";

export const openai: ChangeRecord[] = [
  {
    id: "openai-assistants-api-shutdown",
    provider: "openai",
    subject: "openai",
    target: "Assistants API (/v1/assistants, /v1/threads)",
    kind: "removed",
    effectiveDate: "2026-08-26",
    summary: "The Assistants API, including threads and runs, is shut down.",
    migration:
      "Move to the Responses API (client.responses.create) with the Conversations API for state: threads become " +
      "conversations and runs become responses. Keep assistant instructions and tools in your own code, not in " +
      "reusable prompt objects, which shut down on November 30, 2026.",
    sourceUrl: DEPRECATIONS,
    matchers: [
      { type: "ast", pattern: "$C.beta.assistants" },
      { type: "ast", pattern: "$C.beta.threads" },
      { type: "string", regex: /\/v1\/(assistants|threads)\b/ },
      { type: "string", regex: /^assistants=v\d$/ }, // OpenAI-Beta header
    ],
    verified: true,
  },
  {
    id: "openai-node-v3-sdk",
    category: "sdk_major",
    provider: "openai",
    target: "openai npm package v3 (Configuration, OpenAIApi)",
    kind: "signature_changed",
    summary: "The v3 SDK's Configuration/OpenAIApi client was replaced in v4 and no longer receives updates.",
    migration:
      "Upgrade to openai v4 or later: `new OpenAI({ apiKey })`, then " +
      "`openai.chat.completions.create(...)` instead of `openai.createChatCompletion(...)`. " +
      "Responses are returned directly rather than under `.data`.",
    sourceUrl: "https://github.com/openai/openai-node/discussions/217",
    appliesTo: { package: "openai", range: "<4" },
    matchers: [
      { type: "dependency", package: "openai", range: "<4" },
      { type: "ast", pattern: "new OpenAIApi($$$)" },
      { type: "ast", pattern: "$C.createChatCompletion($$$)" },
      { type: "ast", pattern: "$C.createCompletion($$$)" },
    ],
    verified: true,
  },
  {
    id: "openai-gpt-4.5-preview-retired",
    provider: "openai",
    target: "model gpt-4.5-preview",
    kind: "removed",
    effectiveDate: "2025-07-14",
    summary: "gpt-4.5-preview was removed from the API.",
    migration: "Switch to gpt-4.1, OpenAI's listed replacement.",
    sourceUrl: DEPRECATIONS,
    matchers: [modelIds("gpt-4.5-preview", "gpt-4.5-preview-2025-02-27")],
    verified: true,
  },
  {
    id: "openai-o1-preview-retired",
    provider: "openai",
    target: "model o1-preview",
    kind: "removed",
    effectiveDate: "2025-07-28",
    summary: "o1-preview was removed from the API.",
    migration: "Switch to gpt-5.6-sol. o3, its original replacement, shuts down on December 11, 2026.",
    sourceUrl: DEPRECATIONS,
    matchers: [modelIds("o1-preview", "o1-preview-2024-09-12")],
    verified: true,
  },
  {
    id: "openai-o1-mini-retired",
    provider: "openai",
    target: "model o1-mini",
    kind: "removed",
    effectiveDate: "2025-10-27",
    summary: "o1-mini was removed from the API.",
    migration: "Switch to gpt-5.6-terra. o4-mini, its original replacement, was shut down too.",
    sourceUrl: DEPRECATIONS,
    matchers: [modelIds("o1-mini", "o1-mini-2024-09-12")],
    verified: true,
  },
  {
    id: "openai-gpt-4-32k-retired",
    provider: "openai",
    target: "model gpt-4-32k",
    kind: "removed",
    effectiveDate: "2025-06-06",
    summary: "The gpt-4-32k models were removed from the API.",
    migration: "Switch to gpt-4o, OpenAI's listed replacement.",
    sourceUrl: DEPRECATIONS,
    matchers: [modelIds("gpt-4-32k", "gpt-4-32k-0314", "gpt-4-32k-0613")],
    verified: true,
  },
  {
    id: "openai-legacy-completion-models-retired",
    provider: "openai",
    target: "models text-davinci-003 and other GPT-3 completion models",
    kind: "removed",
    effectiveDate: "2024-01-04",
    summary: "The GPT-3 completion models were removed from the API.",
    migration: "Move to the Responses API with gpt-5.6-terra. gpt-3.5-turbo-instruct, the old Completions replacement, was shut down too.",
    sourceUrl: DEPRECATIONS,
    matchers: [
      modelIds(
        "text-davinci-003",
        "text-davinci-002",
        "text-davinci-001",
        "text-curie-001",
        "text-babbage-001",
        "text-ada-001",
        "code-davinci-002",
      ),
    ],
    verified: true,
  },
  {
    id: "openai-gpt-3-base-models-retired",
    provider: "openai",
    target: "models ada, babbage, curie, davinci",
    kind: "removed",
    effectiveDate: "2024-01-04",
    summary: "The original GPT-3 base models were removed from the API.",
    migration: "Move to the Responses API with gpt-5.6-terra. babbage-002 and davinci-002, their replacements, were shut down too.",
    sourceUrl: DEPRECATIONS,
    // "ada" and "davinci" are ordinary words (Ada is a highlighter language), so only count them as a `model` value.
    matchers: [
      {
        type: "ast",
        rule: {
          kind: "string",
          regex: "^[\"'](ada|babbage|curie|davinci)[\"']$",
          inside: { kind: "pair", has: { field: "key", regex: "^[\"']?model[\"']?$" } },
        },
      },
    ],
    verified: true,
  },
  // Upcoming shutdowns.
  {
    id: "openai-prompts-api-shutdown",
    provider: "openai",
    subject: "openai",
    target: "Prompts API (/v1/prompts) and reusable prompt objects",
    kind: "removed",
    effectiveDate: "2026-11-30",
    summary: "The Prompts API and reusable prompt objects shut down on November 30, 2026.",
    migration: "Move prompt content into application code and pass it as instructions and input.",
    sourceUrl: DEPRECATIONS,
    matchers: [
      { type: "string", regex: /\/v1\/prompts\b/ },
      { type: "string", regex: /^pmpt_[A-Za-z0-9]+$/ },
    ],
    verified: true,
  },
  modelRecord(
    "openai-gpt-image-1.5-shutdown",
    "models gpt-image-1-mini, gpt-image-1.5, chatgpt-image-latest",
    "2026-12-01",
    ["gpt-image-1-mini", "gpt-image-1.5", "gpt-image-1.5-2025-12-16", "chatgpt-image-latest"],
    "Switch to gpt-image-2.6-sunburst or gpt-image-2.6-flare.",
    true,
  ),
  modelRecord(
    "openai-gpt-5-and-o3-shutdown",
    "models gpt-5, gpt-5-mini, gpt-5-nano, gpt-5-pro, o3, o3-pro",
    "2026-12-11",
    [
      "gpt-5", "gpt-5-2025-08-07", "gpt-5-mini", "gpt-5-mini-2025-08-07", "gpt-5-nano", "gpt-5-nano-2025-08-07",
      "gpt-5-pro", "gpt-5-pro-2025-10-06", "o3", "o3-2025-04-16", "o3-pro", "o3-pro-2025-06-10",
    ],
    "Switch gpt-5, gpt-5-pro, o3 and o3-pro to gpt-5.6-sol (with reasoning.mode: pro for the pro models), " +
      "gpt-5-mini to gpt-5.6-terra, and gpt-5-nano to gpt-5.6-luna.",
    true,
  ),
  modelRecord(
    "openai-tts-1-shutdown",
    "models tts-1, tts-1-hd, gpt-4o-mini-tts",
    "2027-01-06",
    ["tts-1", "tts-1-hd", "gpt-4o-mini-tts", "gpt-4o-mini-tts-2025-03-20", "gpt-4o-mini-tts-2025-12-15"],
    "Switch to gpt-realtime-2.1-mini.",
    true,
  ),
  modelRecord(
    "openai-gpt-4o-snapshots-shutdown",
    "models gpt-4o-2024-08-06, gpt-4o-2024-11-20, gpt-4o-mini-2024-07-18, gpt-4.1-2025-04-14, gpt-4.1-mini-2025-04-14",
    "2027-01-14",
    ["gpt-4o-2024-08-06", "gpt-4o-2024-11-20", "gpt-4o-mini-2024-07-18", "gpt-4.1-2025-04-14", "gpt-4.1-mini-2025-04-14"],
    "Switch to gpt-6-luna.",
    true,
  ),
  modelRecord(
    "openai-gpt-realtime-shutdown",
    "models gpt-realtime, gpt-realtime-mini, gpt-audio, gpt-audio-mini, gpt-4o-realtime, gpt-4o-mini-realtime, gpt-4o-audio, gpt-4o-mini-audio, gpt-4o-mini-transcribe-2025-03-20",
    "2027-01-20",
    [
      "gpt-realtime", "gpt-realtime-2025-08-28", "gpt-4o-realtime", "gpt-realtime-mini", "gpt-realtime-mini-2025-12-15",
      "gpt-4o-mini-realtime", "gpt-audio", "gpt-audio-2025-08-28", "gpt-4o-audio", "gpt-audio-mini",
      "gpt-audio-mini-2025-12-15", "gpt-4o-mini-audio", "gpt-4o-mini-transcribe-2025-03-20",
    ],
    "Switch gpt-realtime and gpt-4o-realtime to gpt-realtime-2.1, gpt-realtime-mini and gpt-4o-mini-realtime to gpt-realtime-2.1-mini, " +
      "gpt-audio, gpt-audio-mini, gpt-4o-audio and gpt-4o-mini-audio to gpt-audio-1.5, and gpt-4o-mini-transcribe-2025-03-20 to " +
      "gpt-transcribe (its listed replacement, gpt-4o-mini-transcribe-2025-12-15, shuts down on February 26, 2027).",
    true,
  ),
  {
    id: "openai-whisper-transcribe-shutdown",
    provider: "openai",
    target: "models whisper-1, gpt-4o-transcribe, gpt-4o-mini-transcribe, gpt-4o-transcribe-diarize, and /v1/audio/translations",
    kind: "removed",
    effectiveDate: "2027-02-26",
    summary: "whisper-1, the gpt-4o transcription models and the audio translations endpoint shut down on February 26, 2027.",
    migration: "Transcribe with gpt-transcribe or gpt-live-transcribe, and translate with v1/realtime/translations.",
    sourceUrl: DEPRECATIONS,
    matchers: [
      modelIds(
        "whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe", "gpt-4o-mini-transcribe-2025-12-15",
        "gpt-4o-transcribe-diarize",
      ),
      { type: "string", regex: /\/v1\/audio\/translations\b/ },
      { type: "ast", pattern: "$C.audio.translations.create($$$)" },
    ],
    verified: true,
  },
  modelRecord(
    "openai-gpt-5.1-shutdown",
    "models gpt-5.1, gpt-5.3-codex, gpt-5.4-nano",
    "2027-04-01",
    ["gpt-5.1", "gpt-5.1-2025-11-13", "gpt-5.3-codex", "gpt-5.4-nano", "gpt-5.4-nano-2026-03-17"],
    "Switch gpt-5.1 and gpt-5.3-codex to gpt-6-sol, and gpt-5.4-nano to gpt-6-luna.",
    true,
  ),

  // Shut down in 2026.
  modelRecord(
    "openai-gpt-4-turbo-and-gpt-3.5-shutdown",
    "models gpt-3.5-turbo, gpt-4, gpt-4-turbo, gpt-4-1106-preview, gpt-4o-2024-05-13",
    "2026-10-23",
    [
      "gpt-3.5-turbo", "gpt-3.5-turbo-0125", "gpt-4", "gpt-4-0613", "gpt-4-1106-preview", "gpt-4-turbo",
      "gpt-4-turbo-2024-04-09", "gpt-4o-2024-05-13",
    ],
    "Switch gpt-3.5-turbo to gpt-5.6-terra, and gpt-4, gpt-4-turbo, gpt-4-1106-preview and gpt-4o-2024-05-13 to gpt-5.6-sol.",
    true,
  ),
  modelRecord(
    "openai-o1-o3-mini-o4-mini-shutdown",
    "models o1, o1-pro, o3-mini, o4-mini",
    "2026-10-23",
    ["o1", "o1-2024-12-17", "o1-pro", "o1-pro-2025-03-19", "o3-mini", "o3-mini-2025-01-31", "o4-mini", "o4-mini-2025-04-16"],
    "Switch o1, o1-pro and o3-mini to gpt-5.6-sol (reasoning.mode: pro for o1-pro), and o4-mini to gpt-5.6-terra.",
    true,
  ),
  modelRecord(
    "openai-gpt-4.1-nano-shutdown",
    "model gpt-4.1-nano",
    "2026-10-23",
    ["gpt-4.1-nano", "gpt-4.1-nano-2025-04-14"],
    "Switch to gpt-5.6-luna.",
    true,
  ),
  modelRecord(
    "openai-gpt-image-1-shutdown",
    "model gpt-image-1",
    "2026-10-23",
    ["gpt-image-1"],
    "Switch to gpt-image-2.5-sunburst or gpt-image-2.5-flare.",
    true,
  ),
  modelRecord(
    "openai-gpt-3.5-turbo-instruct-shutdown",
    "models gpt-3.5-turbo-instruct, babbage-002, davinci-002, gpt-3.5-turbo-1106",
    "2026-09-28",
    ["gpt-3.5-turbo-instruct", "babbage-002", "davinci-002", "gpt-3.5-turbo-1106"],
    "Move to the Responses API with gpt-5.6-terra.",
    true,
  ),
  {
    id: "openai-sora-videos-api-shutdown",
    provider: "openai",
    subject: "openai",
    target: "Videos API and models sora-2, sora-2-pro",
    kind: "removed",
    effectiveDate: "2026-09-24",
    summary: "The Videos API and the sora-2 models were shut down on September 24, 2026, with no replacement.",
    migration: "Remove video generation through OpenAI or move it to another provider.",
    sourceUrl: DEPRECATIONS,
    matchers: [
      modelIds("sora-2", "sora-2-pro", "sora-2-2025-10-06", "sora-2-2025-12-08", "sora-2-pro-2025-10-06"),
      { type: "ast", pattern: "$C.videos.create($$$)" },
      { type: "string", regex: /\/v1\/videos\b/ },
    ],
    verified: true,
  },
  {
    id: "openai-realtime-preview-shutdown",
    provider: "openai",
    target: "models gpt-4o-realtime-preview, gpt-4o-audio-preview, and the Realtime API beta",
    kind: "removed",
    effectiveDate: "2026-05-07",
    summary:
      "The gpt-4o realtime and audio preview models were shut down by May 7, 2026, and the Realtime API beta " +
      "(OpenAI-Beta: realtime=v1) on May 12, 2026.",
    migration:
      "Drop the realtime=v1 header and use the GA Realtime API. Switch gpt-4o-realtime-preview to gpt-realtime-1.5, " +
      "gpt-4o-mini-realtime-preview to gpt-realtime-2.1-mini, and gpt-4o-audio-preview and gpt-4o-mini-audio-preview to gpt-audio-1.5.",
    sourceUrl: DEPRECATIONS,
    matchers: [
      modelIds(
        "gpt-4o-realtime-preview", "gpt-4o-realtime-preview-2025-06-03", "gpt-4o-realtime-preview-2024-12-17",
        "gpt-4o-realtime-preview-2024-10-01", "gpt-4o-mini-realtime-preview", "gpt-4o-mini-realtime-preview-2024-12-17",
        "gpt-4o-audio-preview", "gpt-4o-audio-preview-2024-10-01", "gpt-4o-audio-preview-2024-12-17",
        "gpt-4o-mini-audio-preview", "gpt-4o-mini-audio-preview-2024-12-17",
      ),
      { type: "string", regex: /^realtime=v1$/ },
    ],
    verified: true,
  },
  modelRecord(
    "openai-dall-e-shutdown",
    "models dall-e-2, dall-e-3",
    "2026-05-12",
    ["dall-e-2", "dall-e-3"],
    "Switch to gpt-image-2.",
    true,
  ),
  modelRecord(
    "openai-gpt-4-0314-and-turbo-preview-shutdown",
    "models gpt-4-0314, gpt-4-0125-preview, gpt-4-turbo-preview, gpt-4-turbo-preview-completions",
    "2026-03-26",
    ["gpt-4-0314", "gpt-4-0125-preview", "gpt-4-turbo-preview", "gpt-4-turbo-preview-completions"],
    "Switch to gpt-5.6-sol. gpt-5, its original replacement, shuts down on December 11, 2026.",
    true,
  ),
  modelRecord(
    "openai-chatgpt-4o-latest-shutdown",
    "model chatgpt-4o-latest",
    "2026-02-17",
    ["chatgpt-4o-latest"],
    "Switch to gpt-5.6-sol. gpt-5.1-chat-latest, its original replacement, was shut down too.",
    true,
  ),

  // Shut down in 2024 and 2025.
  modelRecord(
    "openai-text-moderation-shutdown",
    "models text-moderation-007, text-moderation-stable, text-moderation-latest",
    "2025-10-27",
    ["text-moderation-007", "text-moderation-stable", "text-moderation-latest"],
    "Switch to omni-moderation-latest.",
    true,
  ),
  modelRecord(
    "openai-gpt-4-vision-preview-shutdown",
    "models gpt-4-vision-preview, gpt-4-1106-vision-preview",
    "2024-12-06",
    ["gpt-4-vision-preview", "gpt-4-1106-vision-preview"],
    "Switch to gpt-4o, OpenAI's listed replacement, which accepts images.",
    true,
  ),
];

function modelRecord(id: string, target: string, effectiveDate: string, ids: string[], migration: string, verified = false): ChangeRecord {
  const day = new Date(effectiveDate).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const these = target.startsWith("models ") ? "these models" : "this model";
  return {
    id,
    provider: "openai",
    target,
    kind: "removed",
    effectiveDate,
    summary: `OpenAI's shutdown date for ${these} is ${day}. Requests to ${these === "this model" ? "it" : "them"} fail from then on.`,
    migration,
    sourceUrl: DEPRECATIONS,
    matchers: [modelIds(...ids)],
    verified,
  };
}
