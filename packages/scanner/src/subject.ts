import type { ChangeCategory, ChangeRecord } from "./types.ts";

/** The package or runtime a change lives in: its subject, the package it applies to, or the dependency it matches. */
export function subjectOf(record: ChangeRecord): string | undefined {
  return (
    record.subject ??
    record.appliesTo?.package ??
    record.matchers.find((m): m is Extract<typeof m, { type: "dependency" }> => m.type === "dependency")?.package
  );
}

/** The record's category: as set, else "deprecation" for a registry notice, else "api". */
export function categoryOf(record: Pick<ChangeRecord, "category" | "origin">): ChangeCategory {
  return record.category ?? (record.origin === "registry" ? "deprecation" : "api");
}

/** How each category reads in reports and on the site. */
export const CATEGORY_LABEL: Record<ChangeCategory, string> = {
  api: "API change",
  sdk_major: "SDK major",
  security: "Security",
  deprecation: "Deprecation",
  framework: "Framework migration",
};

export const CATEGORIES = Object.keys(CATEGORY_LABEL) as ChangeCategory[];
