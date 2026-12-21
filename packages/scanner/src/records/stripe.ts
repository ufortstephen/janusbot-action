import type { ChangeRecord } from "../types.ts";

export const stripe: ChangeRecord[] = [
  {
    id: "stripe-api-version-behind-endive",
    provider: "stripe",
    target: "pinned apiVersion older than 2026-09-30.endive",
    kind: "new_version",
    summary:
      "The Stripe client is pinned to an API version from before the 2026-09-30.endive release. " +
      "Major releases like Endive (and any version before 2024-09-30.acacia) can include breaking changes; the monthly releases between them don't.",
    migration:
      "Read the breaking changes for every release between the pinned version and 2026-09-30.endive, " +
      "update the affected code and webhook handlers, then raise apiVersion.",
    sourceUrl: "https://docs.stripe.com/changelog",
    appliesTo: { package: "stripe", range: "*" },
    matchers: [
      {
        type: "ast",
        rule: {
          kind: "pair",
          all: [
            { has: { field: "key", regex: "^apiVersion$" } },
            { has: { field: "value", regex: String.raw`["'\x60](20(1\d|2[0-5])-|2026-0[1-8]-|2026-09-([01]\d|2\d)\b)` } },
          ],
        },
      },
    ],
    verified: true,
  },
];
