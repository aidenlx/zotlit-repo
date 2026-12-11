import { describe, expect, it } from "vitest";

import { cutoverRefusal } from "./cutover-gate.ts";

const REMOVED = { onStable: true, onNext: false };

const answer =
  (status: number, body: string): typeof fetch =>
  async () =>
    new Response(body, { status });

const silent: typeof fetch = (_, init) =>
  new Promise((_, reject) => {
    const signal = init?.signal;
    signal?.addEventListener("abort", () =>
      reject(
        signal.reason instanceof Error ? signal.reason : new Error("aborted"),
      ),
    );
  });

describe("cutoverRefusal", () => {
  it.each([
    [
      "the manifest is absent",
      { fetch: answer(404, "Not Found") },
      "answers 404",
    ],
    [
      "the answer is not JSON",
      { fetch: answer(200, "<html>") },
      "answers 200 with no JSON",
    ],
    [
      "the manifest names another branch",
      { fetch: answer(200, JSON.stringify({ site: { branch: "next" } })) },
      'names the site branch "next", not "stable"',
    ],
    [
      "the request fails",
      {
        fetch: async () => {
          throw new Error("getaddrinfo ENOTFOUND zotlit.com");
        },
      },
      "could not be read (getaddrinfo ENOTFOUND zotlit.com)",
    ],
    [
      "the server gives no answer in time",
      { fetch: silent, timeoutMs: 20 },
      "gave no answer in 0.02 s",
    ],
  ] as const)("refuses when %s, and names C6", async (_, source, problem) => {
    const refusal = await cutoverRefusal(REMOVED, source);
    expect(refusal).toContain(problem);
    expect(refusal).toContain("production cutover C6");
    expect(refusal).toContain("queue/c6-zotlit-com-cutover.md");
  });

  it("lets the promotion go when the manifest names site branch stable", async () => {
    expect(
      await cutoverRefusal(REMOVED, {
        fetch: answer(
          200,
          JSON.stringify({ site: { branch: "stable", commit: "a" } }),
        ),
      }),
    ).toBeUndefined();
  });

  it.each([
    ["next keeps the workflow", { onStable: true, onNext: true }],
    ["stable has no workflow", { onStable: false, onNext: false }],
  ])("reads no manifest when %s", async (_, workflow) => {
    let reads = 0;
    const counted: typeof fetch = async () => {
      reads += 1;
      return new Response("", { status: 404 });
    };
    expect(await cutoverRefusal(workflow, { fetch: counted })).toBeUndefined();
    expect(reads).toBe(0);
  });
});
