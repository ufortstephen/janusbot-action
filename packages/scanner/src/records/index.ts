import type { ChangeCategory, ChangeRecord } from "../types.ts";
import { aiSdk } from "./ai-sdk.ts";
import { anthropic } from "./anthropic.ts";
import { backendMigrations } from "./backends.ts";
import { frameworkMigrations } from "./frameworks.ts";
import { google } from "./google.ts";
import { googleMaps } from "./google-maps.ts";
import { openai } from "./openai.ts";
import { frameworks, node, nextjs, npmPackages, platforms, react } from "./packages.ts";
import { python } from "./python.ts";
import { sdkMajors } from "./sdk-majors.ts";
import { sentry } from "./sentry.ts";
import { stripe } from "./stripe.ts";

/** Sets the category on records that don't already say. */
const as = (category: ChangeCategory, list: ChangeRecord[]) => list.map((r) => (r.category ? r : { ...r, category }));

export const records: ChangeRecord[] = [
  ...openai,
  ...anthropic,
  ...google,
  ...stripe,
  // Each AI SDK record is a breaking change between majors of the `ai` package.
  ...as("sdk_major", aiSdk),
  ...as("framework", nextjs),
  ...as("framework", react),
  ...node,
  ...platforms,
  ...npmPackages,
  // End-of-life frameworks and libraries (Vue 2, AngularJS, Moment).
  ...as("deprecation", frameworks),
  ...sentry,
  ...googleMaps,
  ...python,
  ...sdkMajors,
  ...frameworkMigrations,
  // End-of-life backends and runtimes too big for one PR (Django, Rails, Spring Boot, Python, .NET).
  ...backendMigrations,
];
