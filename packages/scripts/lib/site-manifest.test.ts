import { describe, expect, it, vi } from "vitest";

import beta from "./__fixtures__/site-manifest/beta.json" with { type: "json" };
import type { ManifestFetch, ManifestRead } from "./site-manifest.ts";
import {
  BETA_MANIFEST_URL,
  PRODUCTION_MANIFEST_URL,
  chooseManifestSource,
  decodeSiteManifest,
  fetchManifest,
  previewAddress,
} from "./site-manifest.ts";

const manifest = decodeSiteManifest(beta, BETA_MANIFEST_URL);
const PAIR_URL =
  "https://feat-x-zotlit-docs-beta.aiden-lx.workers.dev/site-manifest.json";

function fetching(answer: () => Promise<Response>): ManifestFetch & {
  readonly calls: () => number;
} {
  const fetch = vi.fn(answer);
  return {
    fetch,
    attempts: 3,
    retryDelayMs: 0,
    timeoutMs: 1000,
    calls: () => fetch.mock.calls.length,
  };
}

const respond =
  (status: number, body = "", type = "text/html") =>
  () =>
    Promise.resolve(
      new Response(body, { status, headers: { "content-type": type } }),
    );

describe("decodeSiteManifest", () => {
  it("names the URL and the field of a manifest that it cannot read", () => {
    const { contentDigest: _, ...partial } = manifest;
    expect(() => decodeSiteManifest(partial, "https://example.test/m")).toThrow(
      /https:\/\/example\.test\/m is not a site manifest[\s\S]*contentDigest/,
    );
  });
});

describe("previewAddress", () => {
  it("reads the Preview at the slug of the branch", () => {
    expect(previewAddress("feat/Workers_Builds")).toEqual({
      url: "https://feat-workers-builds-zotlit-docs-beta.aiden-lx.workers.dev/site-manifest.json",
    });
  });

  it.each([
    ["has no letter or digit", "功能/网站"],
    ["gives a host label longer than 63 characters", `feat/${"a".repeat(50)}`],
  ])("gives a reason and no address when the branch %s", (_, branch) => {
    expect(previewAddress(branch)).not.toHaveProperty("url");
  });
});

describe("fetchManifest", () => {
  it("reads a manifest", async () => {
    const options = fetching(
      respond(200, JSON.stringify(beta), "application/json"),
    );
    expect(await fetchManifest(BETA_MANIFEST_URL, options)).toEqual({
      url: BETA_MANIFEST_URL,
      manifest,
    });
  });

  it("answers no manifest on a 404, with no second try", async () => {
    const options = fetching(respond(404));
    expect(await fetchManifest(PAIR_URL, options)).toBeUndefined();
    expect(options.calls()).toBe(1);
  });

  it.each([
    ["a 5xx", respond(503), /Last answer: HTTP 503/],
    [
      "a 200 that is not JSON",
      respond(200, "<html>"),
      /Last answer: HTTP 200 with a body that is not JSON \(content type text\/html\)/,
    ],
    [
      "a timeout",
      () =>
        Promise.reject(
          new DOMException("The operation timed out.", "TimeoutError"),
        ),
      /Last answer: no answer: TimeoutError/,
    ],
    [
      "a network error",
      () =>
        Promise.reject(
          new TypeError("fetch failed", {
            cause: new Error("getaddrinfo ENOTFOUND beta.zotlit.com"),
          }),
        ),
      /fetch failed \(getaddrinfo ENOTFOUND beta\.zotlit\.com\)/,
    ],
  ])("fails after each try on %s", async (_, answer, message) => {
    const options = fetching(answer);
    await expect(fetchManifest(BETA_MANIFEST_URL, options)).rejects.toThrow(
      message,
    );
    expect(options.calls()).toBe(3);
  });
});

describe("chooseManifestSource", () => {
  const line: ManifestRead = { url: BETA_MANIFEST_URL, manifest };
  const reader = (
    answers: Record<string, ManifestRead | undefined | Error>,
  ) => {
    const asked: string[] = [];
    const read = (url: string) => {
      asked.push(url);
      const answer = answers[url];
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    };
    return { read, asked };
  };

  it("takes the Preview of the branch as the pair", async () => {
    const pair = {
      url: PAIR_URL,
      manifest: { ...manifest, site: { branch: "feat/x", commit: "c" } },
    };
    const { read } = reader({ [BETA_MANIFEST_URL]: line, [PAIR_URL]: pair });
    expect(
      await chooseManifestSource(
        { base: "next", branch: "feat/x", fork: false },
        read,
      ),
    ).toEqual({
      source: { kind: "pair", ...pair, line },
      pairBranch: "feat/x",
      notes: [`Pair: the Preview at ${PAIR_URL}.`],
    });
  });

  it.each([
    ["has no Preview", undefined, /No Preview at .*wait for its Preview build/],
    [
      "has a Preview of another site branch",
      {
        url: PAIR_URL,
        manifest: { ...manifest, site: { branch: "feat/X", commit: "c" } },
      },
      /site branch feat\/X, not of feat\/x/,
    ],
  ])("reads beta when the branch %s", async (_, answer, note) => {
    const { read } = reader({ [BETA_MANIFEST_URL]: line, [PAIR_URL]: answer });
    const choice = await chooseManifestSource(
      { base: "next", branch: "feat/x", fork: false },
      read,
    );
    expect(choice).toMatchObject({
      source: { kind: "line", ...line },
      pairBranch: "feat/x",
    });
    expect(choice.notes).toEqual([expect.stringMatching(note)]);
  });

  it.each([
    { kind: "from a fork", branch: "feat/x", fork: true, note: /from a fork/ },
    {
      kind: "with a long branch name",
      branch: `feat/${"a".repeat(50)}`,
      fork: false,
      note: /longer than 63 characters/,
    },
  ])(
    "looks for no Preview of a pull request $kind",
    async ({ branch, fork, note }) => {
      const { read, asked } = reader({ [BETA_MANIFEST_URL]: line });
      const choice = await chooseManifestSource(
        { base: "next", branch, fork },
        read,
      );
      expect(asked).toEqual([BETA_MANIFEST_URL]);
      expect(choice).toMatchObject({
        source: { kind: "line" },
        pairBranch: undefined,
      });
      expect(choice.notes).toEqual([expect.stringMatching(note)]);
    },
  );

  const production: ManifestRead = {
    url: PRODUCTION_MANIFEST_URL,
    manifest: {
      ...manifest,
      site: { branch: "stable", commit: "s" },
      contentDigest: "stable",
    },
  };

  it("takes beta as the pair of a promotion into stable and zotlit.com as its line", async () => {
    const { read } = reader({
      [PRODUCTION_MANIFEST_URL]: production,
      [BETA_MANIFEST_URL]: line,
    });
    const choice = await chooseManifestSource(
      { base: "stable", branch: "promote/15604a70ee6b", fork: false },
      read,
    );
    expect(choice).toEqual({
      source: { kind: "pair", ...line, line: production },
      pairBranch: undefined,
      notes: [expect.stringMatching(/promotion/)],
    });
  });

  it.each([
    { kind: "of another branch", branch: "fix/x", fork: false },
    {
      kind: "of a promote/ branch from a fork",
      branch: "promote/x",
      fork: true,
    },
  ])(
    "reads only zotlit.com for a pull request into stable $kind",
    async ({ branch, fork }) => {
      const { read, asked } = reader({
        [PRODUCTION_MANIFEST_URL]: production,
        [BETA_MANIFEST_URL]: line,
      });
      expect(
        await chooseManifestSource({ base: "stable", branch, fork }, read),
      ).toEqual({
        source: { kind: "line", ...production },
        pairBranch: undefined,
        notes: [
          "A pull request into stable has no pair: the check reads zotlit.com.",
        ],
      });
      expect(asked).toEqual([PRODUCTION_MANIFEST_URL]);
    },
  );

  it("fails a promotion into stable when beta answers 404", async () => {
    const { read } = reader({
      [PRODUCTION_MANIFEST_URL]: production,
      [BETA_MANIFEST_URL]: undefined,
    });
    await expect(
      chooseManifestSource(
        { base: "stable", branch: "promote/x", fork: false },
        read,
      ),
    ).rejects.toThrow("beta.zotlit.com must serve the site manifest");
  });

  it("fails a pull request into stable when zotlit.com answers 404", async () => {
    const { read } = reader({ [PRODUCTION_MANIFEST_URL]: undefined });
    await expect(
      chooseManifestSource(
        { base: "stable", branch: "fix/x", fork: false },
        read,
      ),
    ).rejects.toThrow("zotlit.com must serve the site manifest");
  });

  it("fails a pull request into stable when zotlit.com fails", async () => {
    const { read } = reader({
      [PRODUCTION_MANIFEST_URL]: new Error("HTTP 503"),
    });
    await expect(
      chooseManifestSource(
        { base: "stable", branch: "fix/x", fork: false },
        read,
      ),
    ).rejects.toThrow("HTTP 503");
  });
});
