import type { ChangeRecord } from "../types.ts";
import { modelIds } from "./rules.ts";

const CHANGELOG = "https://ai.google.dev/gemini-api/docs/changelog";

export const google: ChangeRecord[] = [
  {
    id: "google-generative-ai-sdk-deprecated",
    provider: "google",
    target: "@google/generative-ai SDK",
    kind: "deprecated",
    effectiveDate: "2025-11-30",
    summary:
      "The legacy Gemini SDK was deprecated on November 30, 2025. It isn't maintained and doesn't support " +
      "newer features such as the Live API and Veo.",
    migration:
      "Move to @google/genai: `new GoogleGenAI({ apiKey })`, then `ai.models.generateContent({ model, contents })` " +
      "instead of `getGenerativeModel(...).generateContent(...)`.",
    sourceUrl: "https://ai.google.dev/gemini-api/docs/libraries",
    replacement: "@google/genai",
    matchers: [
      { type: "dependency", package: "@google/generative-ai", range: "*" },
      { type: "ast", pattern: "new GoogleGenerativeAI($$$)" },
      { type: "string", regex: /^@google\/generative-ai(\/.*)?$/ },
    ],
    verified: true,
  },
  {
    id: "google-gemini-2.5-auto-route",
    provider: "google",
    target: "models gemini-2.5-pro, gemini-2.5-flash",
    kind: "deprecated",
    effectiveDate: "2026-12-01",
    summary:
      "Gemini 2.5 Pro and Flash are deprecated. From December 1, 2026, requests to them are silently routed to " +
      "newer models, so output can change without a code change.",
    migration: "Switch gemini-2.5-pro to gemini-3.8-flash and gemini-2.5-flash to gemini-3.5-flash-lite yourself, and test the output before requests are rerouted.",
    sourceUrl: CHANGELOG,
    matchers: [modelIds("gemini-2.5-pro", "gemini-2.5-flash")],
    verified: true,
  },
  {
    id: "google-imagen-4-shutdown",
    provider: "google",
    target: "models imagen-4.0-generate-001, imagen-4.0-ultra-generate-001, imagen-4.0-fast-generate-001",
    kind: "removed",
    effectiveDate: "2026-08-17",
    summary: "The Imagen 4 models were shut down on August 17, 2026.",
    migration: "Switch to gemini-nano-banana-2.1.",
    sourceUrl: CHANGELOG,
    matchers: [modelIds("imagen-4.0-generate-001", "imagen-4.0-ultra-generate-001", "imagen-4.0-fast-generate-001")],
    verified: true,
  },
  {
    id: "google-veo-2-and-3-shutdown",
    provider: "google",
    target: "models veo-2.0-generate-001, veo-3.0-generate-001, veo-3.0-fast-generate-001",
    kind: "removed",
    effectiveDate: "2026-06-30",
    summary: "Veo 2 and Veo 3.0 were shut down on June 30, 2026.",
    migration: "Switch to veo-3.1-generate-preview or veo-3.1-fast-generate-preview.",
    sourceUrl: CHANGELOG,
    matchers: [modelIds("veo-2.0-generate-001", "veo-3.0-generate-001", "veo-3.0-fast-generate-001")],
    verified: true,
  },
  {
    id: "google-gemini-image-preview-shutdown",
    provider: "google",
    target: "models gemini-3.1-flash-image-preview, gemini-3-pro-image-preview",
    kind: "removed",
    effectiveDate: "2026-06-25",
    summary: "The Gemini 3 image preview models were shut down on June 25, 2026.",
    migration: "Switch gemini-3.1-flash-image-preview to gemini-nano-banana-2.1, and gemini-3-pro-image-preview to gemini-3-pro-image.",
    sourceUrl: CHANGELOG,
    matchers: [modelIds("gemini-3.1-flash-image-preview", "gemini-3-pro-image-preview")],
    verified: true,
  },
  {
    id: "google-gemini-2.0-flash-shutdown",
    provider: "google",
    target: "models gemini-2.0-flash, gemini-2.0-flash-001, gemini-2.0-flash-lite, gemini-2.0-flash-lite-001",
    kind: "removed",
    effectiveDate: "2026-06-01",
    summary: "Gemini 2.0 Flash and Flash-Lite were shut down on June 1, 2026.",
    migration: "Switch gemini-2.0-flash to gemini-3.6-flash, and gemini-2.0-flash-lite to gemini-3.1-flash-lite.",
    sourceUrl: CHANGELOG,
    matchers: [modelIds("gemini-2.0-flash", "gemini-2.0-flash-001", "gemini-2.0-flash-lite", "gemini-2.0-flash-lite-001")],
    verified: true,
  },
  {
    id: "google-gemini-preview-shutdowns-2026",
    provider: "google",
    target: "models gemini-3-pro-preview, gemini-3.1-flash-lite-preview, gemini-2.5-flash-lite-preview-09-2025",
    kind: "removed",
    effectiveDate: "2026-03-09",
    summary:
      "These preview models were shut down between March 9 and May 25, 2026. gemini-3-pro-preview now points " +
      "to gemini-3.1-pro-preview.",
    migration: "Switch gemini-3-pro-preview to gemini-3.1-pro-preview, and gemini-3.1-flash-lite-preview and gemini-2.5-flash-lite-preview-09-2025 to gemini-3.1-flash-lite.",
    sourceUrl: CHANGELOG,
    matchers: [modelIds("gemini-3-pro-preview", "gemini-3.1-flash-lite-preview", "gemini-2.5-flash-lite-preview-09-2025")],
    verified: true,
  },
  {
    id: "google-text-embedding-004-shutdown",
    provider: "google",
    target: "model text-embedding-004",
    kind: "removed",
    effectiveDate: "2026-01-14",
    summary: "text-embedding-004 was shut down on January 14, 2026.",
    migration: "Switch to gemini-embedding-2, then re-embed stored vectors: the embedding spaces differ.",
    sourceUrl: CHANGELOG,
    matchers: [modelIds("text-embedding-004", "models/text-embedding-004")],
    verified: true,
  },
];
