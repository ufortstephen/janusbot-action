import { createHash } from "node:crypto";
import { diffSpecs, type SpecChange } from "./openapi-diff.ts";
import { pathRegex, sdkMethodName, specChangeKind, specChangeTarget, specMigration } from "./openapi-records.ts";
import { pypiName } from "./deps.ts";
import type { ChangeRecord, Matcher } from "./types.ts";

/*
 * Auto-detection for the long tail: public providers that publish an OpenAPI spec but have no reviewed records. A
 * daily job snapshots each spec, diffs it against the day before with the same differ platform teams use, and turns
 * each breaking change into an `origin: "auto"` record. Those are unverified: the scanner reports them, the fixer
 * only opens issues for them, and a person verifies or dismisses each one from the review queue.
 */

export interface PublicSpecSource {
  /** Stable id. Names its snapshot and starts every record id made from it, so it never changes once used. */
  id: string;
  /** The provider as people know it, e.g. "Stripe". Shown wherever its records are. */
  provider: string;
  /**
   * The provider key its records carry, when it isn't the name in lower case with dashes: the key reviewed records
   * already use for the same provider, so both list together (Jira's records are Atlassian's).
   */
  key?: string;
  /** An OpenAPI 3 document, JSON or YAML, with local `$ref`s only. */
  specUrl: string;
  /** The domain APIs.guru lists it under, so importing the directory doesn't add it twice. */
  domain?: string;
  /**
   * Where callers send requests, when the spec's `servers` don't say it usefully (a placeholder or templated host,
   * or none). A `*` in a host matches any part of a host name.
   */
  baseUrls?: string[];
  /**
   * The provider's official JS SDK, when its method names follow from the spec's operationIds, so calls through it
   * are found too (only in repos that depend on one of `packages`). "operationId": the method is the operationId in
   * camelCase, as OpenAPI-generated clients name it (`client.accountsGet()`). "octokit": GitHub's `scope/name` ids
   * become `octokit.rest.scope.name()`, and `octokit.request("GET /path")` routes match too. `python` names the PyPI
   * packages of a generated Python client, whose methods are the operationIds in snake_case (`api.link_token_create(`);
   * Python is matched line by line in `.py` files, only in repos that declare one of them.
   */
  sdk?: { packages: string[]; style: "operationId" | "octokit"; python?: string[] };
}

/**
 * Public specs checked every day, each from the provider's own repo or API. Every URL here was fetched and read when
 * it was added: OpenAPI 3, or Swagger 2.0 (Slack, Netlify, Square, Bitbucket, DocuSign, GitLab, Mailchimp, PlanetScale, Elastic
 * Cloud, Weaviate), which is converted before diffing.
 *
 * `sdk` is set only where the official SDK is generated from this same spec, so its method names follow from the
 * operationIds. Each mapping was checked against the published package's own method names:
 *
 * - JS/TS: Octokit for GitHub; the OpenAPI-generated clients of Plaid, Asana, Datadog, Xero, LaunchDarkly and Neon;
 *   Vercel's `@vercel/sdk` (about nine in ten of the spec's operationIds are its method names, on per-area objects).
 * - Python: plaid-python, asana, datadog-api-client, xero-python and launchdarkly-api.
 *
 * SDKs written by hand or named by other rules (Stripe, OpenAI, Twilio, Box, Telnyx, Intercom, Supabase, Cloudflare,
 * PyGithub and the rest) get URL matching only.
 */
export const PUBLIC_SPEC_SOURCES: PublicSpecSource[] = [
  { id: "stripe", provider: "Stripe", domain: "stripe.com", specUrl: "https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json" },
  {
    id: "github",
    provider: "GitHub",
    domain: "github.com",
    specUrl: "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json",
    sdk: { packages: ["@octokit/rest", "octokit"], style: "octokit" },
  },
  { id: "openai", provider: "OpenAI", domain: "openai.com", specUrl: "https://raw.githubusercontent.com/openai/openai-openapi/master/openapi.yaml" },
  {
    id: "twilio-api",
    provider: "Twilio",
    domain: "twilio.com",
    specUrl: "https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_api_v2010.json",
  },
  {
    id: "twilio-messaging",
    provider: "Twilio",
    domain: "twilio.com",
    specUrl: "https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_messaging_v1.json",
  },
  {
    id: "plaid",
    provider: "Plaid",
    domain: "plaid.com",
    specUrl: "https://raw.githubusercontent.com/plaid/plaid-openapi/master/2020-09-14.yml",
    sdk: { packages: ["plaid"], style: "operationId", python: ["plaid-python"] },
  },
  { id: "discord", provider: "Discord", domain: "discord.com", specUrl: "https://raw.githubusercontent.com/discord/discord-api-spec/main/specs/openapi.json" },
  {
    id: "pagerduty",
    provider: "PagerDuty",
    domain: "pagerduty.com",
    specUrl: "https://raw.githubusercontent.com/PagerDuty/api-schema/main/reference/REST/openapiv3.json",
  },
  {
    id: "asana",
    provider: "Asana",
    domain: "asana.com",
    specUrl: "https://raw.githubusercontent.com/Asana/openapi/master/defs/asana_oas.yaml",
    sdk: { packages: ["asana"], style: "operationId", python: ["asana"] },
  },
  {
    id: "jira",
    provider: "Jira",
    key: "atlassian",
    domain: "atlassian.com",
    specUrl: "https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json",
    // The spec's server is a placeholder; every Jira Cloud site is a subdomain of atlassian.net.
    baseUrls: ["https://*.atlassian.net"],
  },
  {
    id: "datadog-v1",
    provider: "Datadog",
    domain: "datadoghq.com",
    specUrl: "https://raw.githubusercontent.com/DataDog/datadog-api-client-typescript/master/.generator/schemas/v1/openapi.yaml",
    baseUrls: ["https://*.datadoghq.com", "https://*.datadoghq.eu", "https://api.ddog-gov.com"],
    sdk: { packages: ["@datadog/datadog-api-client"], style: "operationId", python: ["datadog-api-client"] },
  },
  {
    id: "datadog-v2",
    provider: "Datadog",
    domain: "datadoghq.com",
    specUrl: "https://raw.githubusercontent.com/DataDog/datadog-api-client-typescript/master/.generator/schemas/v2/openapi.yaml",
    baseUrls: ["https://*.datadoghq.com", "https://*.datadoghq.eu", "https://api.ddog-gov.com"],
    sdk: { packages: ["@datadog/datadog-api-client"], style: "operationId", python: ["datadog-api-client"] },
  },
  {
    id: "xero-accounting",
    provider: "Xero",
    domain: "xero.com",
    specUrl: "https://raw.githubusercontent.com/XeroAPI/Xero-OpenAPI/master/xero_accounting.yaml",
    sdk: { packages: ["xero-node"], style: "operationId", python: ["xero-python"] },
  },
  {
    id: "sentry",
    provider: "Sentry",
    domain: "sentry.io",
    specUrl: "https://raw.githubusercontent.com/getsentry/sentry-api-schema/main/openapi-derefed.json",
    baseUrls: ["https://sentry.io", "https://*.sentry.io"],
  },
  { id: "resend", provider: "Resend", domain: "resend.com", specUrl: "https://raw.githubusercontent.com/resend/resend-openapi/main/resend.yaml" },
  {
    id: "launchdarkly",
    provider: "LaunchDarkly",
    domain: "launchdarkly.com",
    specUrl: "https://app.launchdarkly.com/api/v2/openapi.json",
    sdk: { packages: ["launchdarkly-api-typescript"], style: "operationId", python: ["launchdarkly-api"] },
  },
  { id: "lob", provider: "Lob", domain: "lob.com", specUrl: "https://raw.githubusercontent.com/lob/lob-openapi/main/dist/lob-api-bundled.yml" },
  {
    id: "meraki",
    provider: "Cisco Meraki",
    domain: "meraki.com",
    specUrl: "https://raw.githubusercontent.com/meraki/openapi/master/openapi/spec3.json",
    baseUrls: ["https://api.meraki.com/api/v1"],
  },
  {
    id: "elevenlabs",
    provider: "ElevenLabs",
    domain: "elevenlabs.io",
    specUrl: "https://api.elevenlabs.io/openapi.json",
    // The spec lists no servers.
    baseUrls: ["https://api.elevenlabs.io"],
  },
  { id: "replicate", provider: "Replicate", domain: "replicate.com", specUrl: "https://api.replicate.com/openapi.json" },
  {
    id: "neon",
    provider: "Neon",
    domain: "neon.tech",
    specUrl: "https://neon.tech/api_spec/release/v2.json",
    sdk: { packages: ["@neondatabase/api-client"], style: "operationId" },
  },
  { id: "cloudflare", provider: "Cloudflare", domain: "cloudflare.com", specUrl: "https://raw.githubusercontent.com/cloudflare/api-schemas/main/openapi.json" },
  {
    id: "vercel",
    provider: "Vercel",
    domain: "vercel.com",
    specUrl: "https://openapi.vercel.sh/",
    // `vercel.projects.getProjects()`: `$C` in the pattern matches `vercel.projects`.
    sdk: { packages: ["@vercel/sdk"], style: "operationId" },
  },
  { id: "supabase", provider: "Supabase", domain: "supabase.com", specUrl: "https://api.supabase.com/api/v1-json" },
  { id: "x", provider: "X", domain: "twitter.com", specUrl: "https://api.twitter.com/2/openapi.json", baseUrls: ["https://api.x.com", "https://api.twitter.com"] },
  {
    id: "adyen-checkout",
    provider: "Adyen",
    domain: "adyen.com",
    specUrl: "https://raw.githubusercontent.com/Adyen/adyen-openapi/main/json/CheckoutService-v71.json",
    baseUrls: ["https://checkout-test.adyen.com/v71", "https://*-checkout-live.adyenpayments.com/checkout/v71"],
  },
  { id: "box", provider: "Box", domain: "box.com", specUrl: "https://raw.githubusercontent.com/box/box-openapi/main/openapi.json" },
  {
    id: "intercom",
    provider: "Intercom",
    domain: "intercom.io",
    specUrl: "https://raw.githubusercontent.com/intercom/Intercom-OpenAPI/main/descriptions/2.11/api.intercom.io.yaml",
  },
  { id: "telnyx", provider: "Telnyx", domain: "telnyx.com", specUrl: "https://raw.githubusercontent.com/team-telnyx/openapi/master/openapi/spec3.json" },
  {
    id: "digitalocean",
    provider: "DigitalOcean",
    domain: "digitalocean.com",
    // The bundled build DigitalOcean's docs use. The source repo's spec is split across about 2,000 files, which
    // bundleRefs can read too, but one file is far cheaper to fetch daily.
    specUrl: "https://api-engineering.nyc3.cdn.digitaloceanspaces.com/spec-ci/DigitalOcean-public.v2.yaml",
  },
  { id: "slack", provider: "Slack", domain: "slack.com", specUrl: "https://raw.githubusercontent.com/slackapi/slack-api-specs/master/web-api/slack_web_openapi_v2.json" },
  { id: "netlify", provider: "Netlify", domain: "netlify.com", specUrl: "https://raw.githubusercontent.com/netlify/open-api/master/swagger.yml" },
  {
    id: "square",
    provider: "Square",
    domain: "squareup.com",
    specUrl: "https://raw.githubusercontent.com/square/connect-api-specification/master/api.json",
    baseUrls: ["https://connect.squareup.com", "https://connect.squareupsandbox.com"],
  },
  // Added 2026-11-14 toward the ~100 providers of the coverage plan.
  { id: "twilio-verify", provider: "Twilio", domain: "twilio.com", specUrl: "https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_verify_v2.json" },
  {
    id: "twilio-conversations",
    provider: "Twilio",
    domain: "twilio.com",
    specUrl: "https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_conversations_v1.json",
  },
  { id: "twilio-voice", provider: "Twilio", domain: "twilio.com", specUrl: "https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_voice_v1.json" },
  { id: "sendgrid-mail", provider: "SendGrid", domain: "sendgrid.com", specUrl: "https://raw.githubusercontent.com/twilio/sendgrid-oai/main/spec/json/tsg_mail_v3.json" },
  {
    id: "sendgrid-contacts",
    provider: "SendGrid",
    domain: "sendgrid.com",
    specUrl: "https://raw.githubusercontent.com/twilio/sendgrid-oai/main/spec/json/tsg_mc_contacts_v3.json",
  },
  {
    id: "adyen-management",
    provider: "Adyen",
    domain: "adyen.com",
    specUrl: "https://raw.githubusercontent.com/Adyen/adyen-openapi/main/json/ManagementService-v3.json",
    baseUrls: ["https://management-test.adyen.com/v3", "https://management-live.adyen.com/v3"],
  },
  {
    id: "paypal-orders",
    provider: "PayPal",
    domain: "paypal.com",
    specUrl: "https://raw.githubusercontent.com/paypal/paypal-rest-api-specifications/main/openapi/checkout_orders_v2.json",
    baseUrls: ["https://api-m.paypal.com", "https://api-m.sandbox.paypal.com"],
  },
  {
    id: "paypal-payments",
    provider: "PayPal",
    domain: "paypal.com",
    specUrl: "https://raw.githubusercontent.com/paypal/paypal-rest-api-specifications/main/openapi/payments_payment_v2.json",
    baseUrls: ["https://api-m.paypal.com", "https://api-m.sandbox.paypal.com"],
  },
  { id: "polar", provider: "Polar", domain: "polar.sh", specUrl: "https://api.polar.sh/openapi.json" },
  { id: "ramp", provider: "Ramp", domain: "ramp.com", specUrl: "https://docs.ramp.com/openapi/developer-api.json" },
  {
    id: "docusign-esignature",
    provider: "DocuSign",
    domain: "docusign.net",
    specUrl: "https://raw.githubusercontent.com/docusign/OpenAPI-Specifications/master/esignature.rest.swagger-v2.1.json",
    // Production accounts sit on www, na2, eu and other subdomains; the developer sandbox on demo.
    baseUrls: ["https://*.docusign.net/restapi"],
  },
  { id: "dropbox-sign", provider: "Dropbox Sign", domain: "hellosign.com", specUrl: "https://raw.githubusercontent.com/hellosign/hellosign-openapi/main/openapi.yaml" },
  { id: "cohere", provider: "Cohere", domain: "cohere.com", specUrl: "https://raw.githubusercontent.com/cohere-ai/cohere-developer-experience/main/cohere-openapi.yaml", baseUrls: ["https://api.cohere.com", "https://api.cohere.ai"] },
  { id: "openrouter", provider: "OpenRouter", domain: "openrouter.ai", specUrl: "https://openrouter.ai/openapi.json" },
  { id: "deepgram", provider: "Deepgram", domain: "deepgram.com", specUrl: "https://raw.githubusercontent.com/deepgram/deepgram-api-specs/main/openapi.yml" },
  { id: "vapi", provider: "Vapi", domain: "vapi.ai", specUrl: "https://api.vapi.ai/api-json" },
  { id: "huggingface-hub", provider: "Hugging Face", domain: "huggingface.co", specUrl: "https://huggingface.co/.well-known/openapi.json" },
  { id: "exa", provider: "Exa", domain: "exa.ai", specUrl: "https://raw.githubusercontent.com/exa-labs/openapi-spec/master/exa-openapi-spec.yaml" },
  { id: "firecrawl", provider: "Firecrawl", domain: "firecrawl.dev", specUrl: "https://raw.githubusercontent.com/mendableai/firecrawl/main/apps/api/v1-openapi.json" },
  { id: "e2b", provider: "E2B", domain: "e2b.dev", specUrl: "https://raw.githubusercontent.com/e2b-dev/E2B/main/spec/openapi.yml" },
  { id: "pinecone-control", provider: "Pinecone", domain: "pinecone.io", specUrl: "https://raw.githubusercontent.com/pinecone-io/pinecone-api/main/2025-04/db_control_2025-04.oas.yaml" },
  {
    id: "pinecone-data",
    provider: "Pinecone",
    domain: "pinecone.io",
    specUrl: "https://raw.githubusercontent.com/pinecone-io/pinecone-api/main/2025-04/db_data_2025-04.oas.yaml",
    // Each index has its own host, e.g. my-index-abc123.svc.us-east-1-aws.pinecone.io.
    baseUrls: ["https://*.pinecone.io"],
  },
  // Search and vector databases that are also self-hosted: only their cloud hosts are matched.
  {
    id: "algolia-search",
    provider: "Algolia",
    domain: "algolia.com",
    specUrl: "https://raw.githubusercontent.com/algolia/api-clients-automation/main/specs/bundled/search.yml",
  },
  {
    id: "typesense",
    provider: "Typesense",
    domain: "typesense.org",
    specUrl: "https://raw.githubusercontent.com/typesense/typesense-api-spec/master/openapi.yml",
    baseUrls: ["https://*.typesense.net"],
  },
  {
    id: "meilisearch",
    provider: "Meilisearch",
    domain: "meilisearch.com",
    specUrl: "https://raw.githubusercontent.com/meilisearch/open-api/main/open-api.json",
    baseUrls: ["https://*.meilisearch.io"],
  },
  {
    id: "qdrant",
    provider: "Qdrant",
    domain: "qdrant.tech",
    specUrl: "https://raw.githubusercontent.com/qdrant/qdrant/master/docs/redoc/master/openapi.json",
    baseUrls: ["https://*.cloud.qdrant.io"],
  },
  {
    id: "weaviate",
    provider: "Weaviate",
    domain: "weaviate.io",
    specUrl: "https://raw.githubusercontent.com/weaviate/weaviate/main/openapi-specs/schema.json",
    baseUrls: ["https://*.weaviate.cloud/v1", "https://*.weaviate.network/v1"],
  },
  // Auth, messaging and email.
  { id: "clerk", provider: "Clerk", domain: "clerk.com", specUrl: "https://raw.githubusercontent.com/clerk/openapi-specs/main/bapi/2025-04-10.yml" },
  { id: "workos", provider: "WorkOS", domain: "workos.com", specUrl: "https://raw.githubusercontent.com/workos/openapi-spec/main/spec/open-api-spec.yaml" },
  { id: "svix", provider: "Svix", domain: "svix.com", specUrl: "https://api.svix.com/api/v1/openapi.json" },
  { id: "ably", provider: "Ably", domain: "ably.io", specUrl: "https://raw.githubusercontent.com/ably/open-specs/main/definitions/platform-v1.yaml" },
  { id: "brevo", provider: "Brevo", domain: "brevo.com", specUrl: "https://api.brevo.com/v3/swagger_definition_v3.yml" },
  { id: "klaviyo", provider: "Klaviyo", domain: "klaviyo.com", specUrl: "https://raw.githubusercontent.com/klaviyo/openapi/main/openapi/stable.json" },
  {
    id: "mailchimp-marketing",
    provider: "Mailchimp",
    domain: "mailchimp.com",
    specUrl: "https://api.mailchimp.com/schema/3.0/Swagger.json?expand",
    // The host starts with the account's data center, e.g. us21.api.mailchimp.com.
    baseUrls: ["https://*.api.mailchimp.com/3.0"],
  },
  // Developer tools, infrastructure and data.
  { id: "gitlab", provider: "GitLab", domain: "gitlab.com", specUrl: "https://gitlab.com/gitlab-org/gitlab/-/raw/master/doc/api/openapi/openapi_v2.yaml" },
  { id: "bitbucket", provider: "Bitbucket", domain: "bitbucket.org", specUrl: "https://api.bitbucket.org/swagger.json" },
  {
    id: "jira-software",
    provider: "Jira",
    key: "atlassian",
    domain: "atlassian.com",
    specUrl: "https://developer.atlassian.com/cloud/jira/software/swagger.v3.json",
    baseUrls: ["https://*.atlassian.net"],
  },
  {
    id: "jira-service-management",
    provider: "Jira",
    key: "atlassian",
    domain: "atlassian.com",
    specUrl: "https://developer.atlassian.com/cloud/jira/service-desk/swagger.v3.json",
    baseUrls: ["https://*.atlassian.net"],
  },
  {
    id: "confluence",
    provider: "Confluence",
    key: "atlassian",
    domain: "atlassian.com",
    specUrl: "https://developer.atlassian.com/cloud/confluence/swagger.v3.json",
    baseUrls: ["https://*.atlassian.net"],
  },
  { id: "trello", provider: "Trello", domain: "trello.com", specUrl: "https://developer.atlassian.com/cloud/trello/swagger.v3.json" },
  {
    id: "zendesk",
    provider: "Zendesk",
    domain: "zendesk.com",
    specUrl: "https://developer.zendesk.com/zendesk/oas.yaml",
    // The spec lists no servers; every account is a subdomain.
    baseUrls: ["https://*.zendesk.com"],
  },
  { id: "figma", provider: "Figma", domain: "figma.com", specUrl: "https://raw.githubusercontent.com/figma/rest-api-spec/main/openapi/openapi.yaml" },
  { id: "miro", provider: "Miro", domain: "miro.com", specUrl: "https://raw.githubusercontent.com/miroapp/api-clients/main/packages/generator/spec.json" },
  { id: "webflow", provider: "Webflow", domain: "webflow.com", specUrl: "https://raw.githubusercontent.com/webflow/openapi-spec/main/openapi/v2.yml" },
  { id: "pipedrive", provider: "Pipedrive", domain: "pipedrive.com", specUrl: "https://developers.pipedrive.com/docs/api/v1/openapi.yaml" },
  { id: "attio", provider: "Attio", domain: "attio.com", specUrl: "https://api.attio.com/openapi/api" },
  { id: "apideck-crm", provider: "Apideck", domain: "apideck.com", specUrl: "https://raw.githubusercontent.com/apideck-libraries/openapi-specs/master/crm.yml" },
  { id: "posthog", provider: "PostHog", domain: "posthog.com", specUrl: "https://us.posthog.com/api/schema/" },
  {
    id: "grafana",
    provider: "Grafana",
    domain: "grafana.com",
    specUrl: "https://raw.githubusercontent.com/grafana/grafana/main/public/openapi3.json",
    baseUrls: ["https://*.grafana.net/api"],
  },
  { id: "mux", provider: "Mux", domain: "mux.com", specUrl: "https://www.mux.com/api-spec.json" },
  { id: "spotify", provider: "Spotify", domain: "spotify.com", specUrl: "https://developer.spotify.com/reference/web-api/open-api-schema.yaml" },
  { id: "render", provider: "Render", domain: "render.com", specUrl: "https://api-docs.render.com/openapi/render-public-api-1.json" },
  { id: "hetzner-cloud", provider: "Hetzner", domain: "hetzner.cloud", specUrl: "https://docs.hetzner.cloud/cloud.spec.json" },
  {
    id: "elastic-cloud",
    provider: "Elastic",
    domain: "elastic.co",
    specUrl: "https://raw.githubusercontent.com/elastic/cloud-sdk-go/master/api/apidocs.json",
    baseUrls: ["https://api.elastic-cloud.com/api/v1"],
  },
  { id: "planetscale", provider: "PlanetScale", domain: "planetscale.com", specUrl: "https://api.planetscale.com/v1/openapi-spec" },
  { id: "turso", provider: "Turso", domain: "turso.tech", specUrl: "https://raw.githubusercontent.com/tursodatabase/turso-docs/main/api-reference/openapi.json" },
  // Added 2026-11-18: identity, CRM, payments, AI inference and cloud.
  {
    id: "okta-management",
    provider: "Okta",
    domain: "okta.com",
    specUrl: "https://raw.githubusercontent.com/okta/okta-management-openapi-spec/master/dist/current/management-minimal.yaml",
    // The spec's server is a placeholder; every org is a subdomain.
    baseUrls: ["https://*.okta.com", "https://*.oktapreview.com", "https://*.okta-emea.com"],
  },
  {
    id: "hubspot-contacts",
    provider: "HubSpot",
    domain: "hubapi.com",
    specUrl: "https://raw.githubusercontent.com/HubSpot/HubSpot-public-api-spec-collection/main/PublicApiSpecs/CRM/Contacts/Rollouts/424/v3/contacts.json",
  },
  {
    id: "hubspot-deals",
    provider: "HubSpot",
    domain: "hubapi.com",
    specUrl: "https://raw.githubusercontent.com/HubSpot/HubSpot-public-api-spec-collection/main/PublicApiSpecs/CRM/Deals/Rollouts/424/v3/deals.json",
  },
  { id: "paddle", provider: "Paddle", domain: "paddle.com", specUrl: "https://raw.githubusercontent.com/PaddleHQ/paddle-openapi/main/v1/openapi.yaml" },
  { id: "mollie", provider: "Mollie", domain: "mollie.com", specUrl: "https://raw.githubusercontent.com/mollie/openapi/main/specs.yaml" },
  {
    id: "lithic",
    provider: "Lithic",
    domain: "lithic.com",
    specUrl: "https://raw.githubusercontent.com/lithic-com/lithic-openapi/main/lithic-openapi.yml",
    // The spec lists only the sandbox.
    baseUrls: ["https://api.lithic.com", "https://sandbox.lithic.com"],
  },
  {
    id: "together",
    provider: "Together AI",
    domain: "together.ai",
    specUrl: "https://docs.together.ai/openapi.yaml",
    // api.together.xyz is the older host, still widely called.
    baseUrls: ["https://api.together.ai", "https://api.together.xyz"],
  },
  { id: "perplexity", provider: "Perplexity", domain: "perplexity.ai", specUrl: "https://docs.perplexity.ai/openapi.json" },
  { id: "linode", provider: "Linode", domain: "linode.com", specUrl: "https://raw.githubusercontent.com/linode/linode-api-openapi/main/openapi.json" },
];

/* ---------------------------------------------------------------- APIs.guru */

/** The APIs.guru directory: every API it lists, with the spec it last saw for each. */
export const APIS_GURU_LIST = "https://api.apis.guru/v2/list.json";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/**
 * Sources from the APIs.guru directory (`list.json`), for growing past the seed list. Only OpenAPI 3 entries, at
 * their preferred version; the provider's own spec URL when the directory records one, else the directory's copy.
 * Entries for a domain in `skipDomains` (the seed list's) are left out, and at most `limit` come back.
 */
export function apisGuruSources(list: unknown, { limit = Infinity, skipDomains = new Set<string>() }: { limit?: number; skipDomains?: Set<string> } = {}): PublicSpecSource[] {
  if (!isObj(list)) return [];
  const out: PublicSpecSource[] = [];
  for (const [key, entry] of Object.entries(list)) {
    if (out.length >= limit) break;
    if (!isObj(entry) || typeof entry.preferred !== "string" || !isObj(entry.versions)) continue;
    const version = entry.versions[entry.preferred];
    if (!isObj(version) || typeof version.openapiVer !== "string" || !/^3\./.test(version.openapiVer)) continue;
    const domain = key.split(":")[0]!;
    if (skipDomains.has(domain)) continue;
    const info = isObj(version.info) ? version.info : {};
    const origins = Array.isArray(info["x-origin"]) ? info["x-origin"].filter(isObj) : [];
    const own = origins.findLast((o) => o.format === "openapi" && typeof o.version === "string" && /^3/.test(o.version) && typeof o.url === "string" && /^https:\/\//.test(o.url));
    const specUrl = (own?.url as string | undefined) ?? (typeof version.swaggerUrl === "string" ? version.swaggerUrl : undefined);
    if (!specUrl) continue;
    const id = slug(key);
    if (!id) continue;
    const title = typeof info.title === "string" && info.title.trim() ? info.title.trim().slice(0, 80) : domain;
    out.push({ id: `guru-${id}`, provider: title, domain, specUrl });
  }
  return out;
}

/* ---------------------------------------------------------------- Snapshots */

/** Keys whose values are names mapped to things (fields, status codes, media types): their keys are kept whatever they are. */
const NAME_MAPS = new Set([
  "properties",
  "patternProperties",
  "paths",
  "schemas",
  "responses",
  "parameters",
  "requestBodies",
  "headers",
  "securitySchemes",
  "content",
  "callbacks",
  "links",
  "encoding",
  "variables",
  "definitions",
  "$defs",
]);

/** Prose and samples: they change often and never break a caller. */
const NOISE = new Set(["description", "summary", "example", "examples", "externalDocs", "tags"]);

/** `normalizeSpec` for any part of a spec, such as one file of a spec split across several. */
export function normalizeNode(node: unknown): unknown {
  const walk = (n: unknown, map: boolean): unknown => {
    if (Array.isArray(n)) return n.map((x) => walk(x, false));
    if (!isObj(n)) return n;
    const out: Obj = {};
    for (const key of Object.keys(n).sort()) {
      if (!map && (NOISE.has(key) || key.startsWith("x-"))) continue;
      out[key] = walk(n[key], !map && NAME_MAPS.has(key));
    }
    return out;
  };
  return walk(node, false);
}

/**
 * What of a spec is kept day to day: everything the differ reads, without descriptions, examples, tags and `x-`
 * extensions, keys sorted. A wording fix then leaves the hash alone, and a snapshot takes a fraction of the space.
 */
export function normalizeSpec(doc: unknown): unknown {
  const out = normalizeNode(doc) as Obj;
  // Of `info`, only the version is worth keeping.
  if (isObj(out.info)) out.info = out.info.version === undefined ? {} : { version: out.info.version };
  return out;
}

export const hashSpec = (normalized: unknown) => createHash("sha256").update(JSON.stringify(normalized)).digest("hex");

/**
 * The base URLs a spec's `servers` give, as `pathRegex` takes them: templated parts of the host become `*`, of the
 * path their default. Relative servers, and hosts that are only placeholders, are left out.
 */
export function specServers(doc: unknown): string[] {
  if (!isObj(doc) || !Array.isArray(doc.servers)) return [];
  const out = new Set<string>();
  for (const server of doc.servers) {
    if (!isObj(server) || typeof server.url !== "string") continue;
    const m = /^https?:\/\/([^/]+)(.*)$/.exec(server.url);
    if (!m) continue;
    const vars = isObj(server.variables) ? server.variables : {};
    const host = m[1]!.replace(/\{[^}]*\}/g, "*");
    const path = m[2]!.replace(/\{([^}]*)\}/g, (_, name: string) => {
      const v = vars[name];
      return isObj(v) && typeof v.default === "string" ? v.default : "";
    });
    // At least a registrable name left once the wildcards are gone, e.g. `*.sentry.io` but not `*.*`.
    if (host.replace(/\*/g, "").split(".").filter((p) => p && p !== "-").length < 2) continue;
    out.add(`https://${host}${path.replace(/\/{2,}/g, "/").replace(/\/+$/, "")}`);
  }
  return [...out];
}

/* ------------------------------------------------------------------ Records */

/** Most records one day's diff of one spec makes. More than this usually means the spec was restructured. */
export const MAX_AUTO_CHANGES = 25;

/** The same change gets the same id every time it's seen, so finding it again doesn't add it twice. */
export function autoRecordId(sourceId: string, change: SpecChange): string {
  const path = change.path.replace(/\{[^}]*\}/g, "{}");
  const key = [change.kind, change.method, path, change.location ?? "", change.before ?? "", change.after ?? ""].join("\n");
  return `auto-${sourceId}-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}

/**
 * Where callers of a changed operation show up: full URLs on the provider's hosts only, sent with its method, and calls
 * through the provider's SDK when `sdk` says how its methods are named.
 */
export function autoMatchers(
  change: Pick<SpecChange, "path"> & { method?: string; operationId?: string },
  baseUrls: string[],
  sdk?: PublicSpecSource["sdk"],
): Matcher[] {
  const matchers: Matcher[] = [];
  const url = pathRegex(change.path, baseUrls, { requireHost: true });
  if (url) matchers.push({ type: "string", regex: url, ...(change.method && { method: change.method.toUpperCase() }) });
  if (!sdk) return matchers;
  if (sdk.style === "octokit") {
    const [scope, name, ...rest] = (change.operationId ?? "").split("/");
    const method = name && !rest.length ? sdkMethodName(name) : undefined;
    if (scope && /^[a-z][\w-]*$/.test(scope) && method) {
      const ns = sdkMethodName(scope)!;
      for (const pkg of sdk.packages) {
        matchers.push({ type: "ast", pattern: `$C.rest.${ns}.${method}($$$ARGS)`, requires: { package: pkg } });
        matchers.push({ type: "ast", pattern: `$C.${ns}.${method}($$$ARGS)`, requires: { package: pkg } });
      }
    }
    // `octokit.request("GET /repos/{owner}/{repo}")` names the route exactly as the spec writes it.
    if (change.method) matchers.push({ type: "string", regex: new RegExp(`^${escapeRe(change.method.toUpperCase())} ${escapeRe(change.path)}$`) });
    return matchers;
  }
  const method = change.operationId ? sdkMethodName(change.operationId) : undefined;
  if (method) for (const pkg of sdk.packages) matchers.push({ type: "ast", pattern: `$C.${method}($$$ARGS)`, requires: { package: pkg } });
  const snake = change.operationId ? pythonMethodName(change.operationId) : undefined;
  if (snake) {
    for (const pkg of sdk.python ?? []) {
      matchers.push({ type: "file", path: /\.py$/, regex: new RegExp(`\\.${snake}\\s*\\(`), requires: { package: pypiName(pkg), ecosystem: "pypi" } });
    }
  }
  return matchers;
}

/**
 * A method name as OpenAPI Generator writes it for Python: the operationId in snake_case, a run of capitals kept as
 * one word (`getAPIKey` is get_api_key, `ListMonitors` is list_monitors). Undefined when it isn't a plain name.
 */
export function pythonMethodName(operationId: string): string | undefined {
  const name = operationId
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return /^[a-z][a-z0-9_]*$/.test(name) ? name : undefined;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** The key records from `source` carry: its `key`, or its name in lower case with dashes ("Cisco Meraki" is cisco-meraki). */
export function providerKey(source: Pick<PublicSpecSource, "provider" | "key">): string {
  return source.key ?? (source.provider.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "") || "unknown");
}

/** How a record's provider is written: its display name when it carries one, else its key. */
export const providerLabel = (r: Pick<ChangeRecord, "provider" | "providerName">): string => r.providerName ?? r.provider;

/** A breaking change in a public spec as a record. Unverified until a person checks it against the provider's notes. */
export function autoRecord(
  change: SpecChange,
  source: Pick<PublicSpecSource, "provider" | "specUrl" | "key">,
  meta: { id: string; matchers: Matcher[]; verified?: boolean },
): ChangeRecord {
  return {
    id: meta.id,
    provider: providerKey(source),
    providerName: source.provider,
    target: specChangeTarget(change),
    kind: specChangeKind(change),
    summary: change.message,
    migration: specMigration(change, `Check ${source.provider}'s changelog for the operation that replaces it.`),
    sourceUrl: source.specUrl,
    origin: "auto",
    matchers: meta.matchers,
    verified: meta.verified ?? false,
  };
}

export interface AutoChange {
  id: string;
  change: SpecChange;
  matchers: Matcher[];
}

export interface SpecUpdate {
  /** Breaking changes that can be looked for in code, at most MAX_AUTO_CHANGES. */
  breaking: AutoChange[];
  additions: number;
  /** Breaking changes left out: no provider host to match on, or over the cap. */
  skipped: number;
}

/** What changed for callers between two snapshots of a source's spec. Throws when either isn't OpenAPI 3. */
export function specUpdate(source: PublicSpecSource, before: unknown, after: unknown): SpecUpdate {
  const diff = diffSpecs(before, after);
  const baseUrls = source.baseUrls ?? specServers(after);
  const breaking: AutoChange[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const change of diff.breaking) {
    const id = autoRecordId(source.id, change);
    const matchers = autoMatchers(change, baseUrls, source.sdk);
    if (seen.has(id)) continue;
    seen.add(id);
    if (matchers.length === 0 || breaking.length >= MAX_AUTO_CHANGES) skipped++;
    else breaking.push({ id, change, matchers });
  }
  return { breaking, additions: diff.additions.length, skipped };
}

/* ---------------------------------------------------------------- The gate */

/** Made by auto-detection and not yet checked by a person. */
export const isUnverifiedAuto = (record: Pick<ChangeRecord, "origin" | "verified">) => record.origin === "auto" && !record.verified;

/**
 * Whether a fix for this record may open a pull request. Unverified auto-detected changes only ever get an issue:
 * a spec diff can be wrong about what broke, and a PR asks someone to merge code.
 */
export const mayOpenPullRequest = (record: Pick<ChangeRecord, "origin" | "verified">) => !isUnverifiedAuto(record);
