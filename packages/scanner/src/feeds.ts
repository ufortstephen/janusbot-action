import { createHash } from "node:crypto";
import { pathRegex } from "./openapi-records.ts";
import { modelIds } from "./records/rules.ts";
import type { ChangeCategory, ChangeKind, ChangeRecord, Ecosystem, Matcher } from "./types.ts";

/*
 * Auto-detection beyond OpenAPI specs, where most breaking changes are announced first: model catalogs, changelog and
 * deprecation pages, and SDK release notes. A daily job (apps/web/lib/auto-feeds.ts) reads each source, finds what's
 * new since the day before, and turns each breaking change into an `origin: "auto"` record, unverified until a person
 * checks it, exactly like a spec diff. Everything here is pure: parsing, diffing, checking what a model extracted
 * against the text it read, and building records with matchers that come from code, never from the model.
 */

/* ----------------------------------------------------------------- Sources */

/** A page or feed whose new entries are read for breaking changes. */
export interface FeedSource {
  /** Stable id. Starts every record id made from it, so it never changes once used. */
  id: string;
  /** The provider as people know it. */
  provider: string;
  /** The key its reviewed records already use, when it isn't the name in lower case with dashes. */
  key?: string;
  url: string;
  /**
   * "page": an HTML page, diffed line by line. "feed": RSS or Atom, read entry by entry. "releases": a GitHub release
   * feed for one SDK; only new majors and notes that say something breaks are read.
   */
  format: "page" | "feed" | "releases";
  /** Where callers send requests, so an endpoint a change names is matched as a full URL on these hosts only. */
  baseUrls?: string[];
  /** For "releases", or a page that is one package's CHANGELOG.md: the package. */
  sdk?: { package: string; ecosystem: Ecosystem };
  /** For a repo that tags several packages: only release titles matching this are this SDK's. */
  titleMatch?: RegExp;
  /**
   * For "releases": false when the SDK bumps its major for changes that rarely break callers, so only notes that say
   * something breaks or is deprecated are read.
   */
  majors?: false;
}

const OPENAI = ["https://api.openai.com/v1"];
const ANTHROPIC = ["https://api.anthropic.com/v1"];
const GEMINI = ["https://generativelanguage.googleapis.com"];

/**
 * Pages and feeds checked every day. Each URL was fetched when it was added and serves its text without running
 * JavaScript. Left out: Cloudflare's changelog feed (about 9 MB), and Shopify's (https://shopify.dev/changelog/feed),
 * which answered this job's requests with a 500 when it was added, though it reads fine in a browser (its changelog
 * page is read instead).
 */
export const FEED_SOURCES: FeedSource[] = [
  // Deprecation pages: model retirements and API shutdowns, with dates.
  { id: "openai-deprecations", provider: "OpenAI", key: "openai", url: "https://developers.openai.com/api/docs/deprecations", format: "page", baseUrls: OPENAI },
  { id: "anthropic-deprecations", provider: "Anthropic", key: "anthropic", url: "https://platform.claude.com/docs/en/about-claude/model-deprecations", format: "page", baseUrls: ANTHROPIC },
  { id: "gemini-deprecations", provider: "Google", key: "google", url: "https://ai.google.dev/gemini-api/docs/deprecations", format: "page", baseUrls: GEMINI },
  // Changelogs.
  { id: "gemini-changelog", provider: "Google", key: "google", url: "https://ai.google.dev/gemini-api/docs/changelog", format: "page", baseUrls: GEMINI },
  { id: "stripe-changelog", provider: "Stripe", url: "https://docs.stripe.com/changelog", format: "page", baseUrls: ["https://api.stripe.com"] },
  { id: "twilio-changelog", provider: "Twilio", url: "https://www.twilio.com/en-us/changelog", format: "page", baseUrls: ["https://api.twilio.com", "https://*.twilio.com"] },
  { id: "slack-changelog", provider: "Slack", url: "https://docs.slack.dev/changelog", format: "page", baseUrls: ["https://slack.com/api"] },
  { id: "resend-changelog", provider: "Resend", url: "https://resend.com/changelog", format: "page", baseUrls: ["https://api.resend.com"] },
  { id: "cohere-changelog", provider: "Cohere", url: "https://docs.cohere.com/changelog", format: "page", baseUrls: ["https://api.cohere.com", "https://api.cohere.ai"] },
  { id: "mistral-models", provider: "Mistral", url: "https://docs.mistral.ai/getting-started/models/models_overview/", format: "page", baseUrls: ["https://api.mistral.ai/v1"] },
  { id: "xai-models", provider: "xAI", url: "https://docs.x.ai/docs/models", format: "page", baseUrls: ["https://api.x.ai/v1"] },
  { id: "github-changelog", provider: "GitHub", url: "https://github.blog/changelog/feed/", format: "feed", baseUrls: ["https://api.github.com"] },
  { id: "vercel-changelog", provider: "Vercel", url: "https://vercel.com/changelog/rss.xml", format: "feed", baseUrls: ["https://api.vercel.com"] },
  // SDK releases. Keys match TRACKED_SDKS and the reviewed records.
  ...releases("openai/openai-node", "OpenAI", "openai", { package: "openai", ecosystem: "npm" }),
  ...releases("openai/openai-python", "OpenAI", "openai", { package: "openai", ecosystem: "pypi" }),
  ...releases("anthropics/anthropic-sdk-typescript", "Anthropic", "anthropic", { package: "@anthropic-ai/sdk", ecosystem: "npm" }, /^(sdk-)?v\d/),
  ...releases("anthropics/anthropic-sdk-python", "Anthropic", "anthropic", { package: "anthropic", ecosystem: "pypi" }),
  ...releases("stripe/stripe-node", "Stripe", "stripe", { package: "stripe", ecosystem: "npm" }),
  ...releases("stripe/stripe-python", "Stripe", "stripe", { package: "stripe", ecosystem: "pypi" }),
  ...releases("googleapis/js-genai", "Google", "google", { package: "@google/genai", ecosystem: "npm" }),
  ...releases("googleapis/python-genai", "Google", "google", { package: "google-genai", ecosystem: "pypi" }),
  // Monorepos whose release feed is mostly other packages: their newest 10 entries may never include this one, so
  // the package's own changelog is read as a page instead.
  changelog("vercel-ai", "Vercel AI SDK", "vercel-ai-sdk", "https://raw.githubusercontent.com/vercel/ai/main/packages/ai/CHANGELOG.md", { package: "ai", ecosystem: "npm" }),
  changelog("slack-web-api", "Slack", "slack", "https://raw.githubusercontent.com/slackapi/node-slack-sdk/main/packages/web-api/CHANGELOG.md", { package: "@slack/web-api", ecosystem: "npm" }),
  ...releases("twilio/twilio-node", "Twilio", "twilio", { package: "twilio", ecosystem: "npm" }),
  ...releases("twilio/twilio-python", "Twilio", "twilio", { package: "twilio", ecosystem: "pypi" }),
  ...releases("sendgrid/sendgrid-nodejs", "SendGrid", "sendgrid", { package: "@sendgrid/mail", ecosystem: "npm" }),
  ...releases("octokit/rest.js", "GitHub", "github", { package: "@octokit/rest", ecosystem: "npm" }),
  ...releases("resend/resend-node", "Resend", "resend", { package: "resend", ecosystem: "npm" }),
  ...releases("supabase/supabase-js", "Supabase", "supabase", { package: "@supabase/supabase-js", ecosystem: "npm" }),
  ...releases("mistralai/client-ts", "Mistral", "mistral", { package: "@mistralai/mistralai", ecosystem: "npm" }, /^typescript\b/),
  ...releases("cohere-ai/cohere-typescript", "Cohere", "cohere", { package: "cohere-ai", ecosystem: "npm" }),
  ...releases("pinecone-io/pinecone-ts-client", "Pinecone", "pinecone", { package: "@pinecone-database/pinecone", ecosystem: "npm" }),
  // Official JS SDKs of providers with a public spec. Keys match their PUBLIC_SPEC_SOURCES.
  ...releases("plaid/plaid-node", "Plaid", "plaid", { package: "plaid", ecosystem: "npm" }),
  ...releases("square/square-nodejs-sdk", "Square", "square", { package: "square", ecosystem: "npm" }),
  ...releases("Adyen/adyen-node-api-library", "Adyen", "adyen", { package: "@adyen/api-library", ecosystem: "npm" }),
  ...releases("intercom/intercom-node", "Intercom", "intercom", { package: "intercom-client", ecosystem: "npm" }),
  ...releases("docusign/docusign-esign-node-client", "DocuSign", "docusign", { package: "docusign-esign", ecosystem: "npm" }),
  ...releases("workos/workos-node", "WorkOS", "workos", { package: "@workos-inc/node", ecosystem: "npm" }),
  ...releases("algolia/algoliasearch-client-javascript", "Algolia", "algolia", { package: "algoliasearch", ecosystem: "npm" }),
  ...releases("typesense/typesense-js", "Typesense", "typesense", { package: "typesense", ecosystem: "npm" }),
  ...releases("meilisearch/meilisearch-js", "Meilisearch", "meilisearch", { package: "meilisearch", ecosystem: "npm" }),
  ...releases("weaviate/typescript-client", "Weaviate", "weaviate", { package: "weaviate-client", ecosystem: "npm" }),
  ...releases("muxinc/mux-node-sdk", "Mux", "mux", { package: "@mux/mux-node", ecosystem: "npm" }),
  ...releases("deepgram/deepgram-js-sdk", "Deepgram", "deepgram", { package: "@deepgram/sdk", ecosystem: "npm" }),
  ...releases("VapiAI/server-sdk-typescript", "Vapi", "vapi", { package: "@vapi-ai/server-sdk", ecosystem: "npm" }),
  ...releases("exa-labs/exa-js", "Exa", "exa", { package: "exa-js", ecosystem: "npm" }),
  ...releases("klaviyo/klaviyo-api-node", "Klaviyo", "klaviyo", { package: "klaviyo-api", ecosystem: "npm" }),
  ...releases("getbrevo/brevo-node", "Brevo", "brevo", { package: "@getbrevo/brevo", ecosystem: "npm" }),
  ...releases("ably/ably-js", "Ably", "ably", { package: "ably", ecosystem: "npm" }),
  ...releases("webflow/js-webflow-api", "Webflow", "webflow", { package: "webflow-api", ecosystem: "npm" }),
  ...releases("planetscale/database-js", "PlanetScale", "planetscale", { package: "@planetscale/database", ecosystem: "npm" }),
  ...releases("tursodatabase/libsql-client-ts", "Turso", "turso", { package: "@libsql/client", ecosystem: "npm" }),
  ...releases("okta/okta-sdk-nodejs", "Okta", "okta", { package: "@okta/okta-sdk-nodejs", ecosystem: "npm" }),
  ...releases("HubSpot/hubspot-api-nodejs", "HubSpot", "hubspot", { package: "@hubspot/api-client", ecosystem: "npm" }),
  ...releases("PaddleHQ/paddle-node-sdk", "Paddle", "paddle", { package: "@paddle/paddle-node-sdk", ecosystem: "npm" }),
  ...releases("mollie/mollie-api-node", "Mollie", "mollie", { package: "@mollie/api-client", ecosystem: "npm" }),
  ...releases("togethercomputer/together-typescript", "Together AI", "together-ai", { package: "together-ai", ecosystem: "npm" }),
  ...releases("perplexityai/perplexity-node", "Perplexity", "perplexity", { package: "@perplexity-ai/perplexity_ai", ecosystem: "npm" }),
  // Added 2026-11-18: providers with no public spec, read from their announcements and official SDKs.
  { id: "telegram-bot-api-changelog", provider: "Telegram", url: "https://core.telegram.org/bots/api-changelog", format: "page", baseUrls: ["https://api.telegram.org"] },
  { id: "notion-changelog", provider: "Notion", url: "https://developers.notion.com/page/changelog", format: "page", baseUrls: ["https://api.notion.com/v1"] },
  { id: "shopify-changelog", provider: "Shopify", url: "https://shopify.dev/changelog", format: "page", baseUrls: ["https://*.myshopify.com"] },
  changelog("shopify-api", "Shopify", "shopify", "https://raw.githubusercontent.com/Shopify/shopify-app-js/main/packages/apps/shopify-api/CHANGELOG.md", { package: "@shopify/shopify-api", ecosystem: "npm" }),
  changelog("segment-analytics-node", "Segment", "segment", "https://raw.githubusercontent.com/segmentio/analytics-next/master/packages/node/CHANGELOG.md", { package: "@segment/analytics-node", ecosystem: "npm" }),
  ...releases("makenotion/notion-sdk-js", "Notion", "notion", { package: "@notionhq/client", ecosystem: "npm" }),
  // @linear/sdk takes a new major for nearly every schema change (103.0.0 by 2026-11), so only notes that say so count.
  ...releases("linear/linear", "Linear", "linear", { package: "@linear/sdk", ecosystem: "npm" }, /^@linear\/sdk@/, { majors: false }),
  ...releases("Airtable/airtable.js", "Airtable", "airtable", { package: "airtable", ecosystem: "npm" }),
  ...releases("auth0/node-auth0", "Auth0", "auth0", { package: "auth0", ecosystem: "npm" }),
  ...releases("stytchauth/stytch-node", "Stytch", "stytch", { package: "stytch", ecosystem: "npm" }),
  ...releases("mailgun/mailgun.js", "Mailgun", "mailgun", { package: "mailgun.js", ecosystem: "npm" }),
  ...releases("ActiveCampaign/postmark.js", "Postmark", "postmark", { package: "postmark", ecosystem: "npm" }),
  ...releases("braintree/braintree_node", "Braintree", "braintree", { package: "braintree", ecosystem: "npm" }),
  ...releases("razorpay/razorpay-node", "Razorpay", "razorpay", { package: "razorpay", ecosystem: "npm" }),
  ...releases("mixpanel/mixpanel-node", "Mixpanel", "mixpanel", { package: "mixpanel", ecosystem: "npm" }),
  ...releases("mapbox/mapbox-sdk-js", "Mapbox", "mapbox", { package: "@mapbox/mapbox-sdk", ecosystem: "npm" }),
  ...releases("fastly/fastly-js", "Fastly", "fastly", { package: "fastly", ecosystem: "npm" }),
  ...releases("upstash/redis-js", "Upstash", "upstash", { package: "@upstash/redis", ecosystem: "npm" }, /^@upstash\/redis@/),
  ...releases("groq/groq-typescript", "Groq", "groq", { package: "groq-sdk", ecosystem: "npm" }),
  ...releases("fal-ai/fal-js", "fal", "fal", { package: "@fal-ai/client", ecosystem: "npm" }, /^client-v/),
  ...releases("AssemblyAI/assemblyai-node-sdk", "AssemblyAI", "assemblyai", { package: "assemblyai", ecosystem: "npm" }),
  ...releases("contentful/contentful.js", "Contentful", "contentful", { package: "contentful", ecosystem: "npm" }),
  ...releases("sanity-io/client", "Sanity", "sanity", { package: "@sanity/client", ecosystem: "npm" }),
];

function changelog(id: string, provider: string, key: string, url: string, sdk: FeedSource["sdk"]): FeedSource {
  return { id: `${id}-changelog`, provider, key, url, format: "page", sdk };
}

function releases(repo: string, provider: string, key: string, sdk: FeedSource["sdk"], titleMatch?: RegExp, opts: Pick<FeedSource, "majors"> = {}): FeedSource[] {
  const id = `${repo.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-releases`;
  return [{ id, provider, key, url: `https://github.com/${repo}/releases.atom`, format: "releases", sdk, ...(titleMatch && { titleMatch }), ...opts }];
}

/* ----------------------------------------------------------- Model catalogs */

/** Public lists of models with the date each retires, when the list says. */
export const MODEL_CATALOGS = [
  { id: "ai-gateway", name: "the Vercel AI Gateway", url: "https://ai-gateway.vercel.sh/v1/models" },
  { id: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/api/v1/models" },
] as const;

export type CatalogId = (typeof MODEL_CATALOGS)[number]["id"];

/** What a model costs, in US dollars per million input and output tokens. */
export interface ModelPrice {
  input: number;
  output: number;
}

/** One model as a catalog lists it: who makes it, its id without the maker, when it retires, and what it costs. */
export interface CatalogModel {
  owner: string;
  model: string;
  /** YYYY-MM-DD. */
  retiresOn?: string;
  price?: ModelPrice;
  /** The Gateway's `type` ("language", "embedding", "image"…); for OpenRouter, "language" when it only writes text. */
  type?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const MODEL_ID = /^[a-z0-9][a-z0-9._:-]{0,99}$/i;

const day = (v: unknown): string | undefined => {
  const ms = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return new Date(ms).toISOString().slice(0, 10);
};

/** A per-token price string as dollars per million tokens. OpenRouter's "-1" (the price varies) isn't one. */
const perMillion = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e4) / 1e4 : undefined;
};

/** The Gateway's `pricing.input`/`output`, or OpenRouter's `pricing.prompt`/`completion`; both are per token. */
function priceOf(id: CatalogId, pricing: unknown): ModelPrice | undefined {
  if (!isObj(pricing)) return undefined;
  const input = perMillion(id === "ai-gateway" ? pricing.input : pricing.prompt);
  const output = perMillion(id === "ai-gateway" ? pricing.output : pricing.completion);
  return input === undefined || output === undefined ? undefined : { input, output };
}

function typeOf(id: CatalogId, m: Record<string, unknown>): string | undefined {
  if (id === "ai-gateway") return typeof m.type === "string" ? m.type : undefined;
  const out = isObj(m.architecture) ? m.architecture.output_modalities : undefined;
  if (!Array.isArray(out)) return undefined;
  return out.length === 1 && out[0] === "text" ? "language" : "multimodal";
}

/**
 * A catalog's `data` as models. The Gateway gives `deprecated_at` in milliseconds; OpenRouter gives `expiration_date`
 * as a date. OpenRouter's `:free` and `:batch` routes of one model come back as the model itself, once; the price is the
 * model's own route's, since those routes are discounted.
 */
export function parseCatalog(id: CatalogId, json: unknown): CatalogModel[] {
  const data = isObj(json) && Array.isArray(json.data) ? json.data : [];
  const out = new Map<string, CatalogModel>();
  for (const m of data) {
    if (!isObj(m) || typeof m.id !== "string") continue;
    const [owner, ...rest] = m.id.split("/");
    const route = rest.join("/");
    const model = route.replace(/:[a-z-]+$/, "");
    if (!owner || !MODEL_ID.test(model)) continue;
    const retiresOn = day(id === "ai-gateway" ? m.deprecated_at : m.expiration_date);
    const price = route === model ? priceOf(id, m.pricing) : undefined;
    const type = typeOf(id, m);
    const key = `${owner}/${model}`;
    const seen = out.get(key);
    // The earliest date any route of it gives.
    if (!seen) out.set(key, { owner, model, ...(retiresOn && { retiresOn }), ...(price && { price }), ...(type && { type }) });
    else {
      if (retiresOn && (!seen.retiresOn || retiresOn < seen.retiresOn)) seen.retiresOn = retiresOn;
      if (price) seen.price = price;
      if (type && !seen.type) seen.type = type;
    }
  }
  return [...out.values()];
}

/**
 * Every catalog's models in one list, one row per model id: the earliest retirement date any catalog gives, and the
 * Gateway's price when it lists one, otherwise OpenRouter's (`priceFrom` says which, so prices are only ever compared
 * with the same catalog's).
 */
export type CatalogState = Record<string, { owner: string; retiresOn?: string; in: CatalogId[]; price?: ModelPrice; priceFrom?: CatalogId; type?: string }>;

export function mergeCatalogs(catalogs: Partial<Record<CatalogId, CatalogModel[]>>): CatalogState {
  const state: CatalogState = {};
  for (const c of MODEL_CATALOGS) {
    for (const m of catalogs[c.id] ?? []) {
      const row = (state[m.model] ??= { owner: m.owner, in: [] });
      row.in.push(c.id);
      if (m.retiresOn && (!row.retiresOn || m.retiresOn < row.retiresOn)) row.retiresOn = m.retiresOn;
      if (m.price && !row.price) Object.assign(row, { price: m.price, priceFrom: c.id });
      if (m.type && !row.type) row.type = m.type;
    }
  }
  return state;
}

/** A model new to the catalogs, or one whose price fell. */
export interface PriceEvent {
  kind: "new" | "cheaper";
  model: string;
  owner: string;
  catalog: CatalogId;
  price: ModelPrice;
  /** What it cost before, for `cheaper`. */
  was?: ModelPrice;
}

/**
 * New models and price drops between yesterday's merged catalogs and today's. Only call it when every catalog was read
 * both days: a catalog that failed would hide models, and they'd come back looking new. A drop counts when neither the
 * input nor the output price rose, one fell, and the price comes from the same catalog as yesterday's.
 */
export function priceEvents(before: CatalogState, after: CatalogState): PriceEvent[] {
  const events: PriceEvent[] = [];
  for (const [model, now] of Object.entries(after)) {
    if (!now.price || !now.priceFrom) continue;
    const was = before[model];
    const base = { model, owner: now.owner, catalog: now.priceFrom, price: now.price };
    if (!was) events.push({ kind: "new", ...base });
    else if (was.price && was.priceFrom === now.priceFrom) {
      const { input, output } = now.price;
      if (input <= was.price.input && output <= was.price.output && (input < was.price.input || output < was.price.output)) {
        events.push({ kind: "cheaper", ...base, was: was.price });
      }
    }
  }
  return events;
}

/* ------------------------------------------------------------------ Changes */

/**
 * A breaking change found in a feed, as stored: everything its record needs except the id, matchers and verification,
 * which the row keeps.
 */
export interface FeedChange {
  /** The key the record carries. */
  providerKey: string;
  target: string;
  kind: ChangeKind;
  effectiveDate?: string;
  summary: string;
  migration: string;
  sourceUrl: string;
  category?: ChangeCategory;
  subject?: string;
  ecosystem?: Ecosystem;
  appliesTo?: { package: string; range: string };
  /** The words in the source it rests on, for the reviewer. */
  quote?: string;
  /** Why a reviewer should look twice, when the evidence is thin. */
  note?: string;
}

const PROVIDER_KEYS: Record<string, string> = { "x-ai": "xai", xai: "xai", "meta-llama": "meta", mistralai: "mistral", "z-ai": "zhipu", zai: "zhipu" };
const catalogName = (id: CatalogId) => MODEL_CATALOGS.find((c) => c.id === id)!.name;
/** "The Vercel AI Gateway and OpenRouter", for the start of a sentence, and whether that's more than one. */
const catalogsNamed = (ids: CatalogId[]) => {
  const names = ids.map(catalogName).join(" and ");
  return { names: names[0]!.toUpperCase() + names.slice(1), plural: ids.length > 1 };
};

/**
 * What changed between yesterday's merged catalogs and today's. A model given a retirement date (or an earlier one) is
 * deprecated from that date. A model gone from every catalog is taken as retired, but only when every catalog was
 * read both days, since one that failed would make all its models look gone; and it's marked for a second look, as a
 * catalog can drop a model its maker still serves. `covered` says a reviewed record already tracks the id.
 */
export function catalogChanges(
  before: CatalogState,
  after: CatalogState,
  { today, complete, covered = () => false }: { today: string; complete: boolean; covered?: (model: string) => boolean },
): FeedChange[] {
  const changes: FeedChange[] = [];
  for (const [model, now] of Object.entries(after)) {
    const was = before[model];
    if (!now.retiresOn || covered(model)) continue;
    if (was?.retiresOn && was.retiresOn <= now.retiresOn) continue;
    const where = catalogsNamed(now.in);
    const past = now.retiresOn <= today;
    changes.push({
      providerKey: PROVIDER_KEYS[now.owner] ?? now.owner,
      target: `model ${model}`,
      kind: past ? "removed" : "deprecated",
      effectiveDate: now.retiresOn,
      summary: past
        ? `${where.names} retired ${model} on ${now.retiresOn}.`
        : `${where.names} ${where.plural ? "list" : "lists"} ${model} as retiring on ${now.retiresOn}.`,
      migration: `Move off ${model} before ${now.retiresOn}. Check ${now.owner}'s deprecation notes for the model that replaces it.`,
      sourceUrl: MODEL_CATALOGS.find((c) => c.id === now.in[0])!.url,
      note: "From a model catalog, not the maker's own notice. Check the maker's deprecation page before verifying.",
    });
  }
  if (!complete) return changes;
  for (const [model, was] of Object.entries(before)) {
    if (after[model] || covered(model)) continue;
    changes.push({
      providerKey: PROVIDER_KEYS[was.owner] ?? was.owner,
      target: `model ${model}`,
      kind: "removed",
      ...(was.retiresOn && { effectiveDate: was.retiresOn }),
      summary: `${model} is gone from ${was.in.map(catalogName).join(" and ")}${was.retiresOn ? `, which listed it as retiring on ${was.retiresOn}` : ""}.`,
      migration: `Check whether ${was.owner} still serves ${model}, and move to the model it names as the replacement.`,
      sourceUrl: MODEL_CATALOGS.find((c) => c.id === was.in[0])!.url,
      note: "Gone from the catalogs without a notice. A catalog can drop a model its maker still serves; check before verifying.",
    });
  }
  return changes;
}

/** Matches a model id exactly, with or without a gateway prefix such as `openai/`. */
export const modelMatchers = (target: string): Matcher[] => {
  const id = /^model (.+)$/.exec(target)?.[1];
  return id ? [modelIds(id)] : [];
};

/** Whether a reviewed record already says this model id is going away. */
export function coveredModel(model: string, reviewed: ChangeRecord[]): boolean {
  return reviewed.some(
    (r) => (r.kind === "removed" || r.kind === "deprecated") && r.matchers.some((m) => m.type === "string" && !m.method && m.regex.test(model)),
  );
}

/* -------------------------------------------------------------------- Text */

/** Page text without markup: scripts and styles dropped, block ends as line breaks, entities for the common few. */
export function htmlText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|li|h[1-6]|div|section|article|tr|td|th|br)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
}

/** Words that say something stops working or changes under callers. */
export const BREAKING_SIGNAL = /\b(deprecat\w*|sunset\w*|remov\w*|retir\w*|shut(?:ting)? down|end of life|end-of-life|breaking|no longer (?:supported|available)|discontinu\w*|decommission\w*|migrat\w*)\b/i;

const lineHash = (line: string) => createHash("sha256").update(line).digest("hex").slice(0, 12);

/** Each line's hash, the state a page keeps between days. */
export const pageLines = (text: string): string[] => [...new Set(text.split("\n").map(lineHash))];

/** How many lines before a new one are sent with it, so a table row comes with its heading. */
const CONTEXT = 3;

/**
 * The lines of `text` that weren't on the page last time (`before`, as hashes), each run of them with the few lines
 * before it, marked `+` for new and ` ` for context. `share` is the part of the page that's new, so a redesign can be
 * told from news.
 */
export function newPageText(before: string[], text: string): { excerpt: string; lines: number; share: number } {
  const known = new Set(before);
  const lines = text.split("\n");
  const fresh = lines.map((l) => !known.has(lineHash(l)));
  const keep = new Set<number>();
  fresh.forEach((isNew, i) => {
    if (!isNew) return;
    for (let j = Math.max(0, i - CONTEXT); j <= i; j++) keep.add(j);
  });
  const out: string[] = [];
  let last = -2;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i > last + 1 && out.length) out.push("...");
    out.push(`${fresh[i] ? "+" : " "} ${lines[i]}`);
    last = i;
  }
  const count = fresh.filter(Boolean).length;
  return { excerpt: out.join("\n"), lines: count, share: lines.length ? count / lines.length : 0 };
}

/* ------------------------------------------------------------------- Feeds */

export interface FeedEntry {
  id: string;
  title: string;
  link?: string;
  date?: string;
  /** The entry's body as plain text. */
  text: string;
}

const decode = (s: string) =>
  s
    .replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");

const tag = (xml: string, name: string): string | undefined => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(xml);
  return m ? decode(m[1]!) : undefined;
};

/** The entries of an RSS or Atom feed, newest first as feeds list them. No XML library: these feeds are simple. */
export function parseFeed(xml: string): FeedEntry[] {
  const blocks = xml.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) ?? [];
  const entries: FeedEntry[] = [];
  for (const block of blocks) {
    const title = htmlText(tag(block, "title") ?? "").replace(/\n/g, " ");
    const link = /<link[^>]*\bhref="([^"]+)"/i.exec(block)?.[1] ?? tag(block, "link")?.trim();
    const id = (tag(block, "guid") ?? tag(block, "id") ?? link ?? title).trim();
    const date = day(tag(block, "pubDate") ?? tag(block, "published") ?? tag(block, "updated"));
    const body = tag(block, "content:encoded") ?? tag(block, "content") ?? tag(block, "description") ?? tag(block, "summary") ?? "";
    if (!id) continue;
    entries.push({ id, title, ...(link && { link: decode(link) }), ...(date && { date }), text: htmlText(body) });
  }
  return entries;
}

/** The version a release title names, e.g. `v5.0.0-beta.1`, `ai@7.0.0` or `typescript - v3.5.0 - 2026-11-01`. */
export function releaseVersion(title: string): { major: number; minor: number; patch: number; pre?: string } | undefined {
  const m = /(\d+)\.(\d+)\.(\d+)(?:-([\w.]+))?/.exec(title);
  if (!m) return undefined;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), ...(m[4] && { pre: m[4] }) };
}

/**
 * A release worth reading: a new major (or a prerelease of one), unless the source says its majors don't mean much, or
 * notes that call something breaking or deprecated. Narrower than BREAKING_SIGNAL, since release notes often say
 * "nothing removed".
 */
export function releaseWorthReading(entry: FeedEntry, source?: Pick<FeedSource, "majors">): boolean {
  const v = releaseVersion(entry.title);
  if (source?.majors !== false && v && v.major > 0 && v.minor === 0 && v.patch === 0) return true;
  return /\b(breaking|deprecat\w*)\b/i.test(entry.text);
}

/* --------------------------------------------------------------- Extraction */

/** One breaking change as the model reads it out of a source's new text. Nothing here is trusted until checked. */
export interface ExtractedChange {
  target: string;
  kind: "removed" | "renamed" | "signature_changed" | "deprecated";
  effectiveDate: string | null;
  summary: string;
  migration: string;
  /** Words copied from the text that say so. */
  quote: string;
  modelIds: string[];
  endpoints: { method: string | null; path: string }[];
  /** For an SDK: methods as they're called, e.g. `beta.assistants.create`. */
  sdkMethods: string[];
  /** For an SDK: the first version without the old behaviour, e.g. `5.0.0`. */
  fixedIn: string | null;
  /** False when the text leaves it unclear whether callers break. */
  confident: boolean;
  /** The link of the entry it came from, when the text had several. */
  link: string | null;
}

const squash = (s: string) => s.toLowerCase().replace(/[\s`*_"'“”‘’]+/g, " ").trim();

/** Where `quote` is in `text`, ignoring case, spacing, quotes and Markdown emphasis; -1 when it isn't. Both squashed. */
export function quoteAt(quote: string, text: string): { at: number; squashed: string } {
  const squashed = squash(text);
  const q = squash(quote);
  return { at: q.length < 12 ? -1 : squashed.indexOf(q), squashed };
}
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const DOTTED = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){0,5}$/;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * A change the model extracted, checked against the text it read and made into a stored change and its matchers. Null
 * when it doesn't hold up: the quote isn't in the text, or nothing it names can be looked for in code. Every model id,
 * path and method it names must appear in the text, so a guess can't become a matcher.
 */
export function acceptExtracted(
  item: ExtractedChange,
  text: string,
  source: FeedSource,
  fallbackUrl: string,
): { change: FeedChange; matchers: Matcher[] } | null {
  const plain = squash(text);
  if (squash(item.quote).length < 12 || !plain.includes(squash(item.quote))) return null;
  const ids = item.modelIds.filter((id) => MODEL_ID.test(id) && text.includes(id));
  const endpoints = item.endpoints.filter((e) => /^\/[\w{}/.:-]+$/.test(e.path) && text.includes(e.path.replace(/\{[^}]*\}.*$/, "")));
  const methods = source.sdk?.ecosystem === "npm" ? item.sdkMethods.filter((m) => DOTTED.test(m) && text.includes(m.split(".").pop()!)) : [];
  const fixedMajor = item.fixedIn ? releaseVersion(`${item.fixedIn}${/^\d+$/.test(item.fixedIn) ? ".0.0" : /^\d+\.\d+$/.test(item.fixedIn) ? ".0" : ""}`)?.major : undefined;

  const matchers: Matcher[] = [];
  if (ids.length) matchers.push(modelIds(...ids));
  for (const e of endpoints) {
    const regex = pathRegex(e.path, source.baseUrls ?? [], { requireHost: true });
    const method = e.method?.toUpperCase();
    if (regex) matchers.push({ type: "string", regex, ...(method && METHODS.has(method) && { method }) });
  }
  const sdk = source.sdk;
  const range = fixedMajor ? `<${fixedMajor}.0.0` : undefined;
  if (sdk) {
    for (const m of methods) matchers.push({ type: "ast", pattern: `$C.${m}($$$ARGS)`, requires: { package: sdk.package, ecosystem: sdk.ecosystem } });
    // A major that changes the SDK with nothing more specific to look for: every repo below it.
    if (range && matchers.length === 0) matchers.push({ type: "dependency", package: sdk.package, range, ecosystem: sdk.ecosystem });
  }
  if (matchers.length === 0) return null;

  const date = item.effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(item.effectiveDate) && !Number.isNaN(Date.parse(item.effectiveDate)) ? item.effectiveDate : undefined;
  const link = item.link && /^https:\/\//.test(item.link) && text.includes(item.link) ? item.link : fallbackUrl;
  const change: FeedChange = {
    providerKey: source.key ?? source.provider.toLowerCase().replace(/[^a-z0-9.]+/g, "-"),
    target: clip(item.target.trim() || ids[0] || endpoints[0]?.path || sdk?.package || source.provider, 200),
    kind: item.kind,
    ...(date && { effectiveDate: date }),
    summary: clip(item.summary.trim(), 600),
    migration: clip(item.migration.trim() || `Read ${source.provider}'s notes and update the affected calls.`, 800),
    sourceUrl: link,
    quote: clip(item.quote.trim(), 400),
    ...(!item.confident && { note: "The source is unclear about whether callers break. Read it before verifying." }),
  };
  if (sdk) {
    change.subject = sdk.package;
    change.ecosystem = sdk.ecosystem;
    if (range) {
      change.category = "sdk_major";
      change.appliesTo = { package: sdk.package, range };
    }
  }
  return { change, matchers };
}

/** A stored change's id: the source and what changed, so the same change read again tomorrow isn't stored twice. */
export function feedChangeId(sourceId: string, change: Pick<FeedChange, "kind" | "target">): string {
  const key = [change.kind, change.target.toLowerCase().replace(/\s+/g, " ").trim()].join("\n");
  return `auto-${sourceId}-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}

/** A stored feed change as a record. Unverified until a person checks it against the source. */
export function feedRecord(change: FeedChange, meta: { id: string; providerName: string; matchers: Matcher[]; verified?: boolean }): ChangeRecord {
  return {
    id: meta.id,
    provider: change.providerKey,
    providerName: meta.providerName,
    target: change.target,
    kind: change.kind,
    ...(change.effectiveDate && { effectiveDate: change.effectiveDate }),
    summary: change.summary,
    migration: change.migration,
    sourceUrl: change.sourceUrl,
    ...(change.category && { category: change.category }),
    ...(change.subject && { subject: change.subject }),
    ...(change.ecosystem && { ecosystem: change.ecosystem }),
    ...(change.appliesTo && { appliesTo: change.appliesTo }),
    origin: "auto",
    matchers: meta.matchers,
    verified: meta.verified ?? false,
  };
}
