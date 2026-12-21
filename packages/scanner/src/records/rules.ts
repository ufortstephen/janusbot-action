import type { Matcher } from "../types.ts";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Matches string literals that are exactly one of `ids`, optionally behind a
 * gateway-style provider prefix such as `openai/` or `anthropic/`.
 */
export function modelIds(...ids: string[]): Matcher {
  return { type: "string", regex: new RegExp(`^(?:[\\w-]+/)?(?:${ids.map(escape).join("|")})$`), model: true };
}

/** Matches an object property named `key` passed (at any depth) to a call of one of `callees`. */
export function objectKey(key: string, callees: string[]): Matcher {
  return {
    type: "ast",
    rule: {
      kind: "pair",
      has: { field: "key", regex: `^${escape(key)}$` },
      inside: {
        kind: "call_expression",
        has: { field: "function", regex: `^(${callees.map(escape).join("|")})$` },
        stopBy: "end",
      },
    },
  };
}

/** Matches an object property named `key` passed to a call whose callee text matches `callee`, e.g. `\.messages\.create$`. */
export function callKey(key: string, callee: string): Matcher {
  return {
    type: "ast",
    rule: {
      kind: "pair",
      has: { field: "key", regex: `^${escape(key)}$` },
      inside: { kind: "call_expression", has: { field: "function", regex: callee }, stopBy: "end" },
    },
  };
}
