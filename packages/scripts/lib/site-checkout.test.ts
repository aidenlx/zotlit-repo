import { describe, expect, it } from "vitest";

import { siteCheckoutDir } from "./site-checkout.ts";

describe("siteCheckoutDir", () => {
  const root = "/work/zotlit-repo.feat-x";
  const pair = "/work/zotlit-site.feat-x";

  it("takes ZOTLIT_SITE_DIR first", () => {
    expect(
      siteCheckoutDir(root, "feat/x", {
        env: { ZOTLIT_SITE_DIR: "/elsewhere/site" },
        exists: () => true,
      }),
    ).toBe("/elsewhere/site");
  });

  it("takes the worktree of the same branch, with / as -", () => {
    expect(
      siteCheckoutDir(root, "feat/x", {
        env: {},
        exists: (path) => path === pair,
      }),
    ).toBe(pair);
  });

  it("falls back to zotlit-site beside the product checkout", () => {
    expect(
      siteCheckoutDir(root, "feat/x", { env: {}, exists: () => false }),
    ).toBe("/work/zotlit-site");
    expect(siteCheckoutDir(root, null, { env: {}, exists: () => true })).toBe(
      "/work/zotlit-site",
    );
  });
});
