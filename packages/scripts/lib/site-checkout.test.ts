import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { siteCheckout, siteCheckoutDir } from "./site-checkout.ts";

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

describe("siteCheckout", () => {
  it("takes ZOTLIT_SITE_DIR without asking git for the branch", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "site-checkout-"));
    try {
      await writeFile(join(scratch, "content.config.ts"), "");
      expect(
        siteCheckout(join(scratch, "not-a-git-checkout"), undefined, {
          ZOTLIT_SITE_DIR: scratch,
        }),
      ).toBe(scratch);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
