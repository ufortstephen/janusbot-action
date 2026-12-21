import { MARKER } from "./format.ts";

export interface CommentTarget {
  /** `owner/repo`. */
  repo: string;
  pr: number;
  token: string;
  /** GITHUB_API_URL, so it works on GitHub Enterprise Server too. */
  api?: string;
}

type Result = { posted: "created" | "updated" | "skipped" } | { error: string };

async function github<T>(t: CommentTarget, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${t.api ?? "https://api.github.com"}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${t.token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<T>;
}

/** Our earlier comment on the PR, if there is one. Looks through the first 500 comments, newest page last. */
async function findComment(t: CommentTarget): Promise<number | undefined> {
  for (let page = 1; page <= 5; page++) {
    const comments = await github<{ id: number; body?: string }[]>(
      t,
      "GET",
      `/repos/${t.repo}/issues/${t.pr}/comments?per_page=100&page=${page}`,
    );
    const ours = comments.find((c) => c.body?.includes(MARKER));
    if (ours) return ours.id;
    if (comments.length < 100) return undefined;
  }
  return undefined;
}

/**
 * Edits our comment on the PR to `body`, or adds one. A clean scan only edits an existing comment, so a PR that never
 * had findings gets no comment at all. Errors come back instead of throwing: a fork's PR gets a read-only token, and
 * that shouldn't fail the scan.
 */
export async function upsertComment(t: CommentTarget, body: string, clean: boolean): Promise<Result> {
  try {
    const id = await findComment(t);
    if (id !== undefined) {
      await github(t, "PATCH", `/repos/${t.repo}/issues/comments/${id}`, { body });
      return { posted: "updated" };
    }
    if (clean) return { posted: "skipped" };
    await github(t, "POST", `/repos/${t.repo}/issues/${t.pr}/comments`, { body });
    return { posted: "created" };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
