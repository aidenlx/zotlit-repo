import { describe, expect, it } from "vitest";

import { cutoverRefusal } from "./cutover-gate.ts";

const answer =
  (status: number, body: string): typeof fetch =>
  async () =>
    new Response(body, { status });

describe("cutoverRefusal", () => {
  it.each([
    ["the manifest is absent", answer(404, "Not Found"), "answers 404"],
    [
      "the answer is not JSON",
      answer(200, "<html>"),
      "answers 200 with no JSON",
    ],
    [
      "the manifest names another branch",
      answer(200, JSON.stringify({ site: { branch: "next" } })),
      'names the site branch "next", not "stable"',
    ],
    [
      "the request fails",
      async () => {
        throw new Error("getaddrinfo ENOTFOUND zotlit.com");
      },
      "could not be read (getaddrinfo ENOTFOUND zotlit.com)",
    ],
  ] as const)(
    "refuses when %s, and names C6",
    async (_, fetchManifest, problem) => {
      const refusal = await cutoverRefusal(fetchManifest);
      expect(refusal).toContain(problem);
      expect(refusal).toContain("production cutover C6");
      expect(refusal).toContain("queue/c6-zotlit-com-cutover.md");
    },
  );

  it("lets the promotion go when the manifest names site branch stable", async () => {
    expect(
      await cutoverRefusal(
        answer(
          200,
          JSON.stringify({ site: { branch: "stable", commit: "a" } }),
        ),
      ),
    ).toBeUndefined();
  });
});
